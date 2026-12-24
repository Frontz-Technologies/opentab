"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, sql } from "drizzle-orm";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { db } from "@/lib/db";
import {
  storeImportTempFile,
  getImportTempFile,
  deleteTempFile,
  isMissingFileError,
} from "@/lib/expenses/file-storage";
import { parseCsv } from "@/lib/import/core/parser";
import { isValidImportId } from "@/lib/import/import-id";
import {
  contacts,
  expenses,
  invoices,
  invoiceItems,
  creditNotes,
  creditNoteItems,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { getImporter } from "@/lib/import/importers";
import {
  isRowError,
  oversizedDocumentBlocker,
  runImport,
  ImportInterruptedError,
  type FinalCounts,
} from "@/lib/import/core/runner";
import { getTranslations } from "next-intl/server";
import { validateRows } from "@/lib/import/core/validator";
import { getUserNumberFormat } from "@/app/(app)/documents/user-number-format";
import {
  getAiColumnMatches,
  type AiSuggestion,
} from "@/lib/import/core/ai-match";
import { getAiSettings, getAiSettingsSecret } from "@/lib/ai";
import { findAiLimitError } from "@/lib/ai-usage";
import { computeIdempotencyKey } from "@/lib/import/core/idempotency";
import { groupRowsByInvoice } from "@/lib/import/importers/invoices";
import { groupRowsByCreditNote } from "@/lib/import/importers/credit-notes";
import {
  aiSuggestionsInputSchema,
  type AiSuggestionsInput,
  type AmountMessages,
  documentSettler,
  completeDocuments,
  type DocumentKind,
  resolveExpenseRows,
  resolveRates,
} from "@/lib/import";

import { nextSequenceNumbers } from "@/lib/sequences";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import type { ImportRunResult, RowResult } from "@/lib/import/core/types";
import type { PgTable } from "drizzle-orm/pg-core";

const log = createLogger("import-actions");

interface CommitArgs {
  entityKey: string;
  importId: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  autoCreateToggles: Record<string, boolean>;
}

export interface ParsedSummary {
  importId: string;
  headers: string[];
  rowCount: number;
  sample: Record<string, string>[];
}

const SAMPLE_ROW_CAP = 50;

export async function uploadImportCsv(
  formData: FormData,
): Promise<{ ok: true; parsed: ParsedSummary } | { ok: false; error: string }> {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, error: FORBIDDEN };

  const file = formData.get("file");
  if (!(file instanceof Blob)) {
    return { ok: false, error: "No file supplied" };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const originalName = file instanceof File ? file.name : "import.csv";

  let parsed;
  try {
    parsed = await parseCsv(buffer);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to parse CSV",
    };
  }

  const importId = `tmp_${randomUUID()}`;
  await storeImportTempFile(principal.orgId, importId, buffer, originalName);

  return {
    ok: true,
    parsed: {
      importId,
      headers: parsed.headers,
      rowCount: parsed.rows.length,
      sample: parsed.rows.slice(0, SAMPLE_ROW_CAP),
    },
  };
}

const TABLE_BY_ENTITY: Record<string, PgTable> = {
  contacts,
  expenses,
  invoices,
  "credit-notes": creditNotes,
};

// The texts for an amount, a line total or a name that a row cannot hold.
function amountMessages(
  t: Awaited<ReturnType<typeof getTranslations<"import">>>,
): AmountMessages {
  return {
    missing: (field) => t("errorAmountMissing", { field }),
    unreadable: (field, value, decimals) =>
      t("errorAmountUnreadable", { field, value, decimals }),
    ambiguous: (field, value) => t("errorAmountAmbiguous", { field, value }),
    tooHigh: (field, value, max) =>
      t("errorAmountTooHigh", { field, value, max }),
    lineTotalTooHigh: (value, max) =>
      t("errorLineTotalTooHigh", { value, max }),
    nameTooLong: (max) => t("errorNameTooLong", { max }),
    invalidDate: () => t("errorInvalidDate"),
    textTooLong: (max) => t("errorTextTooLong", { max }),
    taxExceedsTotal: () => t("errorTaxExceedsTotal"),
  };
}

function buildInsertForEntity(entityKey: string, orgId: string) {
  switch (entityKey) {
    case "contacts":
      return (row: Record<string, unknown>) => ({
        orgId,
        type: row.type ?? "client",
        classification: row.classification ?? "business",
        company: row.company ?? null,
        firstName: row.firstName ?? null,
        lastName: row.lastName ?? null,
        displayName: row.displayName,
        email: row.email ?? null,
        phone: row.phone ?? null,
        vatNumber: row.vatNumber ?? null,
        countryCode: row.countryCode ?? null,
        addressLine1: row.addressLine1 ?? null,
        city: row.city ?? null,
        postalCode: row.postalCode ?? null,
        defaultPaymentTerms: row.defaultPaymentTerms ?? 30,
      });
    case "expenses":
      return (row: Record<string, unknown>) => ({
        orgId,
        expenseDate: row.expenseDate,
        paymentDate: row.paymentDate ?? null,
        currencyCode: row.currencyCode ?? "EUR",
        exchangeRate: row.__exchangeRate ?? "1.000000",
        categoryId: row.__categoryId ?? null,
        subtotal: row.subtotal ?? row.total,
        taxAmount: row.taxAmount ?? "0.00",
        total: row.total,
        contactName: row.supplierName ?? null,
        contactVatNumber: row.supplierVat ?? null,
        // The expense number comes from the organisation's sequence, set
        // by the runner (`numbering`).
        supplierInvoiceNumber: row.supplierInvoiceNumber ?? null,
        source: "import",
        description: row.notes ?? null,
      });
    case "invoices":
      return (row: Record<string, unknown>) => ({
        orgId,
        contactId: row.__contactId,
        // Empty-number rows import as DRAFT; numbered rows as SENT. opentab
        // assigns the number on first publish.
        status: row.invoiceNumber ? 2 : 1,
        invoiceNumber: row.invoiceNumber ?? null,
        issueDate: row.issueDate,
        dueDate: row.dueDate ?? null,
        currencyCode: row.currencyCode,
        exchangeRate: row.__exchangeRate,
        subtotal: row.total,
        taxAmount: "0.00",
        total: row.total,
        balance: row.total,
        contactName: row.contactName,
        contactVatNumber: row.contactVatNumber ?? null,
      });
    case "credit-notes":
      return (row: Record<string, unknown>) => ({
        orgId,
        contactId: row.__contactId,
        invoiceId: row.__parentInvoiceId ?? null,
        // Same status rule as invoices: empty number → DRAFT, else
        // SENT (CREDIT_NOTE_STATUS.SENT = 3, DRAFT = 1).
        status: row.creditNoteNumber ? 3 : 1,
        creditNoteNumber: row.creditNoteNumber ?? null,
        issueDate: row.issueDate,
        currencyCode: row.currencyCode,
        exchangeRate: row.__exchangeRate,
        subtotal: row.total,
        taxAmount: "0.00",
        total: row.total,
        contactName: row.contactName,
        contactVatNumber: row.contactVatNumber ?? null,
        reason: row.reason,
        reasonNote: row.reasonNote ?? null,
      });
    default:
      throw new Error(`unknown entity: ${entityKey}`);
  }
}

type CommitRows = RowResult<Record<string, unknown>>[];

// Settles the rows of a document import: unticked, blocked and oversized
// documents leave whole. See `documentSettler`.
function buildSettle(
  args: CommitArgs,
  fileRows: Record<string, string>[],
  t: Awaited<ReturnType<typeof getTranslations<"import">>>,
): (rows: CommitRows) => CommitRows {
  const settleDocuments = documentSettler(
    args.entityKey,
    fileRows,
    args.mapping,
    new Set(args.skippedByUser),
    (number, row) => t("errorDocumentRefused", { number, row }),
    (number, rows) => t("errorMixedCurrencies", { number, rows }),
    (number, max) => t("errorDocumentTaxTooHigh", { number, max }),
  );
  const limitDocuments = oversizedDocumentBlocker(
    args.entityKey,
    fileRows,
    args.mapping,
    (number, max) => t("errorDocumentTooLong", { number, max }),
  );
  return (rows) => limitDocuments(settleDocuments(rows));
}

// The steps that can block a row, in order. `settle` runs after each one.
async function resolveCommitRows(
  args: CommitArgs,
  orgId: string,
  fileRows: Record<string, string>[],
  settled: CommitRows,
  settle: (rows: CommitRows) => CommitRows,
  noRateText: (currency: string, base: string, date: string) => string,
  contactRefusedText: string,
): Promise<CommitRows> {
  let resolved = settled;
  // contactId is notNull, so resolve names in one batch lookup; unresolved rows
  // become "blocked" to avoid an FK failure. Credit notes link a parent invoice
  // by number, never create it.
  if (args.entityKey === "invoices" || args.entityKey === "credit-notes") {
    // Rates first, so a document without a rate creates no contact.
    resolved = settle(
      await resolveRates(orgId, resolved, fileRows, "issueDate", noRateText),
    );
    // Defaults to true; the wizard sets false for strict mode.
    const autoCreateContact = args.autoCreateToggles.contact !== false;
    resolved = settle(
      await resolveInvoiceContactIds(
        orgId,
        resolved,
        autoCreateContact,
        fileRows,
        contactRefusedText,
      ),
    );
  }
  if (args.entityKey === "credit-notes") {
    resolved = settle(await linkParentInvoiceIds(orgId, resolved));
  }
  if (args.entityKey === "expenses") {
    resolved = await resolveExpenseRows(orgId, resolved, fileRows, noRateText);
  }
  return resolved;
}

function refusedCommit() {
  return {
    created: 0,
    skippedDup: 0,
    skippedByUser: 0,
    failed: 0,
    errorCsv: null,
    ok: false as const,
    error: FORBIDDEN,
  };
}

// The counts of a run. The error file holds the values of the rows: never log it.
const countsOf = (r: ImportRunResult) => ({
  created: r.created,
  skippedDup: r.skippedDup,
  skippedByUser: r.skippedByUser,
  failed: r.failed,
  completed: r.completed,
});

// The run entry of an import: the counts, and `interrupted` after a crash.
function recordRun(
  tx: Db,
  orgId: string,
  userId: string,
  entity: string,
  unticked: number,
  counts: FinalCounts,
) {
  const { interrupted, ...rest } = counts;
  return recordActivityInTx(tx, {
    orgId,
    entityType: ENTITY_TYPE.IMPORT,
    entityId: orgId,
    userId,
    type: ACTIVITY_TYPE.IMPORT_RUN_COMPLETED,
    payload: {
      entity,
      ...rest,
      skippedByUser: rest.skippedByUser + unticked,
      ...(interrupted && { interrupted }),
    },
  });
}

const failedCommit = (error: string) => ({
  created: 0,
  skippedDup: 0,
  skippedByUser: 0,
  failed: 0,
  errorCsv: null,
  ok: false as const,
  error,
});

export async function commitImport(args: CommitArgs) {
  const principal = await authorize("settings.manage");
  if (!principal) return refusedCommit();

  const orgId = principal.orgId;
  const importer = getImporter(args.entityKey);

  if (!isValidImportId(args.importId)) {
    return {
      created: 0,
      skippedDup: 0,
      skippedByUser: 0,
      failed: 0,
      errorCsv: null,
      ok: false as const,
      error: "Invalid import session — please re-upload the file.",
    };
  }

  const storageKey = `${orgId}/imports/tmp/${args.importId}.csv`;

  let buffer: Buffer;
  try {
    buffer = await getImportTempFile(storageKey);
  } catch (err) {
    // Only a genuinely missing file counts as expired; S3 5xx, IAM, network and
    // malformed-key errors propagate as 500.
    if (!isMissingFileError(err)) throw err;
    return {
      created: 0,
      skippedDup: 0,
      skippedByUser: 0,
      failed: 0,
      errorCsv: null,
      ok: false as const,
      error: "Import session expired — please re-upload the file.",
    };
  }

  let parsed;
  try {
    parsed = await parseCsv(buffer);
  } catch (err) {
    return {
      created: 0,
      skippedDup: 0,
      skippedByUser: 0,
      failed: 0,
      errorCsv: null,
      ok: false as const,
      error: err instanceof Error ? err.message : "Failed to parse CSV",
    };
  }

  // Amounts are read the way this user writes numbers, as in the money input.
  const t = await getTranslations("import");
  const numberFormat = (await getUserNumberFormat(principal.userId)) ?? "eu";
  const validated = validateRows(
    parsed.rows,
    args.mapping,
    importer,
    orgId,
    numberFormat,
    amountMessages(t),
  );

  // A numbered invoice or credit note imports whole or not at all. Settle after
  // every step that can block a row, so a refused document leaves no stub
  // contact or lines; a later DB refusal keeps the stub.
  const settle = buildSettle(args, parsed.rows, t);
  const settled = settle(validated);
  const unticked = validated.length - settled.length;

  const resolved = await resolveCommitRows(
    args,
    orgId,
    parsed.rows,
    settled,
    settle,
    (currency, base, date) => t("errorNoRate", { currency, base, date }),
    t("errorContactNotCreated"),
  );

  const isDocument =
    args.entityKey === "invoices" || args.entityKey === "credit-notes";
  const run = await runImport({
    orgId,
    userId: principal.userId,
    descriptor: importer,
    rows: resolved,
    skippedByUser: new Set<number>(),
    table: TABLE_BY_ENTITY[args.entityKey],
    buildInsert: buildInsertForEntity(args.entityKey, orgId),
    numbering:
      args.entityKey === "expenses"
        ? {
            column: "expenseNumber",
            next: (tx, count) =>
              nextSequenceNumbers(tx, orgId, "expense", count),
          }
        : undefined,
    // Each batch saves headers, lines, VAT and numbers in one transaction. The
    // runner saves headers only: the dedup on a shared key swallows later rows
    // of a document, so its lines are added here.
    addChildren: isDocument
      ? (tx, docs, landedIds) =>
          completeDocuments(
            tx,
            args.entityKey as DocumentKind,
            orgId,
            principal.userId,
            docs,
            landedIds,
          )
      : undefined,
    // The last batch records the run, so an untraceable import is not saved.
    finalize: (tx, counts) =>
      recordRun(tx, orgId, principal.userId, args.entityKey, unticked, counts),
    rowRefusedMessage: t("errorRowRefused"),
    rowDiffersMessage: t("errorDocumentDiffers"),
    fileRows: parsed.rows,
  }).catch((err) => {
    if (!(err instanceof ImportInterruptedError)) throw err;
    return err;
  });
  if (run instanceof ImportInterruptedError) {
    revalidatePath(`/${args.entityKey}`);
    return failedCommit(t("errorInterrupted", { count: run.saved }));
  }
  const result = run;
  result.skippedByUser += unticked;

  log.info("import committed", {
    orgId,
    entityKey: args.entityKey,
    ...countsOf(result),
  });

  revalidatePath(`/${args.entityKey}`);
  // Delete only on success so a thrown error leaves the CSV for retry; the 24h
  // TTL sweep catches files the user never retries.
  await deleteTempFile(storageKey);
  return { success: true, ...result };
}

// Idempotently deletes an in-flight import's temp CSV when the user leaves.
// beforeunload uses /api/import/cleanup: Server Actions can't take beacons.
export async function cleanupImport(args: { importId: string }) {
  const principal = await authorize("settings.manage");
  if (!principal) return { ok: false, error: "forbidden" };
  // Only touches `${orgId}/imports/tmp/`.
  if (!isValidImportId(args.importId)) return { ok: false };
  const key = `${principal.orgId}/imports/tmp/${args.importId}.csv`;
  await deleteTempFile(key);
  return { ok: true };
}

// Batch contact-name → id lookup for invoice/credit-note imports. Unresolved
// names get a stub contact, or the row is blocked.
async function resolveInvoiceContactIds(
  orgId: string,
  rows: RowResult<Record<string, unknown>>[],
  autoCreate: boolean,
  fileRows: Record<string, string>[],
  contactRefusedText: string,
): Promise<RowResult<Record<string, unknown>>[]> {
  const distinctNames = new Set<string>();
  for (const r of rows) {
    if (r.kind === "blocked") continue;
    const name = r.data.contactName as string | undefined;
    if (name) distinctNames.add(name);
  }
  if (distinctNames.size === 0) return rows;

  const found = await db
    .select({ id: contacts.id, displayName: contacts.displayName })
    .from(contacts)
    .where(
      and(
        eq(contacts.orgId, orgId),
        inArray(contacts.displayName, Array.from(distinctNames)),
      ),
    );
  const nameToId = new Map(found.map((c) => [c.displayName, c.id]));
  // Names whose stub contact the database refused (a value too long for a
  // column): their documents are refused, the rest of the file still imports.
  let refusedNames = new Set<string>();

  // ON CONFLICT DO NOTHING on the import_idempotency_key partial-unique index
  // keeps re-imports from creating duplicate stubs.
  if (autoCreate) {
    const missingNames = Array.from(distinctNames).filter(
      (n) => !nameToId.has(n),
    );
    if (missingNames.length > 0) {
      // Per-name idempotency key. Stable across imports of the same
      // displayName so the same stub is reused on re-import.
      const stubsToInsert = missingNames.map((name) => {
        // Find the first row carrying this contactName to grab vat
        // (if any) — best-effort enrichment, no-op if no vat in CSV.
        let vat: string | undefined;
        for (const r of rows) {
          if (r.kind === "blocked") continue;
          if (r.data.contactName === name) {
            vat = r.data.contactVatNumber as string | undefined;
            break;
          }
        }
        return {
          orgId,
          type: "client" as const,
          classification: "business" as const,
          displayName: name,
          vatNumber: vat ?? null,
          importIdempotencyKey: computeIdempotencyKey([
            orgId,
            "auto-contact",
            name.toLowerCase(),
          ]),
        };
      });
      refusedNames = await insertContactStubs(stubsToInsert);
      // Re-query to pick up the auto-created ids (and any that lost
      // a race against another import — ON CONFLICT swallows them).
      const refound = await db
        .select({ id: contacts.id, displayName: contacts.displayName })
        .from(contacts)
        .where(
          and(
            eq(contacts.orgId, orgId),
            inArray(contacts.displayName, missingNames),
          ),
        );
      for (const c of refound) nameToId.set(c.displayName, c.id);
    }
  }

  return rows.map((r) => {
    if (r.kind === "blocked") return r;
    const name = r.data.contactName as string | undefined;
    const id = name ? nameToId.get(name) : undefined;
    if (name && !id && refusedNames.has(name)) {
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: fileRows[r.rowNumber - 2] ?? {},
        messages: [contactRefusedText],
      };
    }
    if (!id) {
      return {
        kind: "blocked",
        rowNumber: r.rowNumber,
        raw: { contactName: name ?? "" },
        messages: [
          `contactName: contact "${name ?? ""}" not found in this org. Toggle "Create missing contacts automatically" in the Map step, or create it via /import/contacts first.`,
        ],
      };
    }
    return {
      ...r,
      data: { ...r.data, __contactId: id },
    };
  });
}

// Inserts stubs in one statement; on rejection retries one by one and returns
// refused names so one bad contact doesn't fail the file.
async function insertContactStubs(
  stubs: (typeof contacts.$inferInsert)[],
): Promise<Set<string>> {
  const refused = new Set<string>();
  try {
    await db.insert(contacts).values(stubs).onConflictDoNothing();
    return refused;
  } catch (err) {
    if (!isRowError(err)) throw err;
  }
  for (const stub of stubs) {
    try {
      await db.insert(contacts).values(stub).onConflictDoNothing();
    } catch (err) {
      if (!isRowError(err)) throw err;
      refused.add(stub.displayName);
    }
  }
  return refused;
}

// Links a parent invoice by number only; never auto-creates it. Unresolved
// parentInvoiceNumber stays NULL (standalone credit note).
async function linkParentInvoiceIds(
  orgId: string,
  rows: RowResult<Record<string, unknown>>[],
): Promise<RowResult<Record<string, unknown>>[]> {
  const distinctNumbers = new Set<string>();
  for (const r of rows) {
    if (r.kind === "blocked") continue;
    const num = r.data.parentInvoiceNumber as string | undefined;
    if (num) distinctNumbers.add(num);
  }
  if (distinctNumbers.size === 0) return rows;

  const found = await db
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber })
    .from(invoices)
    .where(
      and(
        eq(invoices.orgId, orgId),
        inArray(invoices.invoiceNumber, Array.from(distinctNumbers)),
      ),
    );
  const numToId = new Map(
    found
      .filter((i): i is { id: string; invoiceNumber: string } =>
        Boolean(i.invoiceNumber),
      )
      .map((i) => [i.invoiceNumber, i.id]),
  );

  return rows.map((r) => {
    if (r.kind === "blocked") return r;
    const num = r.data.parentInvoiceNumber as string | undefined;
    const id = num ? numToId.get(num) : undefined;
    return {
      ...r,
      data: { ...r.data, __parentInvoiceId: id },
    };
  });
}

// Server-rendered sample CSV — header row only, derived from the
// descriptor's fields list. Required fields come first.
export async function getSampleCsv(
  entityKey: string,
): Promise<
  { success: true; csv: string } | { success: false; error: typeof FORBIDDEN }
> {
  if (!(await authorize("settings.manage"))) {
    return { success: false, error: FORBIDDEN };
  }

  const importer = getImporter(entityKey);
  const required = importer.fields.filter((f) => f.required).map((f) => f.name);
  const optional = importer.fields
    .filter((f) => !f.required)
    .map((f) => f.name);
  return {
    success: true,
    csv: [...required, ...optional].join(",") + "\n",
  };
}

export async function getAiSuggestions(
  entityKey: string,
  input: AiSuggestionsInput,
): Promise<AiSuggestion[] | { error: "ai_budget_exceeded" | "ai_config" }> {
  const principal = await authorize("settings.manage");
  if (!principal) return [];

  const parsed = aiSuggestionsInputSchema.safeParse({ ...input, entityKey });
  if (!parsed.success) {
    const t = await getTranslations("import");
    throw new Error(t("errorInvalidAiInput"));
  }

  const importer = getImporter(parsed.data.entityKey);

  // The organisation's AI switch overrides a deployment key, as in mail
  // reading: off means no suggestions. No settings row: the key applies.
  const settings = await getAiSettings(principal.orgId);
  if (settings && !settings.enabled) return [];

  const aiSecrets = await getAiSettingsSecret(principal.orgId, "extraction");
  if (!aiSecrets?.apiKey) return [];

  try {
    return await getAiColumnMatches({
      apiKey: aiSecrets.apiKey,
      baseUrl: aiSecrets.baseUrl,
      model: aiSecrets.model,
      usage: {
        orgId: principal.orgId,
        feature: "import_match",
        keySource: aiSecrets.keySource,
      },
      entityKey: parsed.data.entityKey,
      fields: importer.fields.map((f) => ({
        name: f.name,
        required: f.required,
        hint: f.hint,
        confirmOnly: f.confirmOnly,
      })),
      unmappedHeaders: parsed.data.unmappedHeaders,
      samplesByHeader: parsed.data.samplesByHeader,
    });
  } catch (err) {
    const limit = findAiLimitError(err);
    if (limit?.code === "ai_budget_exceeded") {
      return { error: "ai_budget_exceeded" };
    }
    if (limit) return { error: "ai_config" };
    throw err;
  }
}
