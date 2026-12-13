"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getSession } from "@/lib/session";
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
import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { getImporter } from "@/lib/import/importers";
import {
  isRowError,
  oversizedDocumentBlocker,
  runImport,
} from "@/lib/import/core/runner";
import { getTranslations } from "next-intl/server";
import { validateRows } from "@/lib/import/core/validator";
import { getUserNumberFormat } from "@/app/(app)/documents/user-number-format";
import {
  getAiColumnMatches,
  type AiSuggestion,
} from "@/lib/import/core/ai-match";
import { getAiSettings, getAiSettingsSecret } from "@/lib/ai";
import { computeIdempotencyKey } from "@/lib/import/core/idempotency";
import { groupRowsByInvoice } from "@/lib/import/importers/invoices";
import { groupRowsByCreditNote } from "@/lib/import/importers/credit-notes";
import {
  aiSuggestionsInputSchema,
  type AiSuggestionsInput,
  type AmountMessages,
  documentSettler,
  resolveExpenseRows,
  resolveRates,
} from "@/lib/import";

import { nextExpenseNumbers, type ExpenseTx } from "@/lib/expenses";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import type { RowResult } from "@/lib/import/core/types";
import type { PgTable } from "drizzle-orm/pg-core";

const log = createLogger("import-actions");

interface CommitArgs {
  entityKey: string;
  importId: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  autoCreateToggles: Record<string, boolean>;
}

function ensureOwnerOrAdmin(role: string | undefined) {
  if (role !== "owner" && role !== "admin") {
    throw new Error("Forbidden");
  }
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
  const session = await getSession();
  if (!session) return { ok: false, error: "Unauthorized" };
  try {
    ensureOwnerOrAdmin(session.role);
  } catch {
    return { ok: false, error: "Forbidden" };
  }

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
  await storeImportTempFile(session.org.id, importId, buffer, originalName);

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
        // Empty-number rows import as DRAFT — opentab assigns the
        // number on first publish via the deferred-numbering pattern.
        // Numbered rows import as SENT.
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
  // Invoice + credit-note rows need a real contactId (notNull at DB
  // level). Pre-resolve via a single batch lookup over distinct
  // contactNames; rows whose contact isn't found get demoted to
  // "blocked" so the batch insert doesn't trip the FK. For credit
  // notes we ALSO opportunistically link parent invoices by number
  // (link-only, never auto-create the parent).
  if (args.entityKey === "invoices" || args.entityKey === "credit-notes") {
    // Rates first, so a document without a rate creates no contact.
    resolved = settle(
      await resolveRates(orgId, resolved, fileRows, "issueDate", noRateText),
    );
    // autoCreateToggles.contact defaults to true — most imports want
    // the auto-create-on-the-fly behaviour. Set to false in the
    // wizard for strict mode.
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

export async function commitImport(args: CommitArgs) {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  ensureOwnerOrAdmin(session.role);

  const orgId = session.org.id;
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
    // Narrow to "file is genuinely missing" — TTL sweep, abandoned
    // wizard, idempotent double-commit. Anything else (S3 5xx, IAM
    // denial, network blip, malformed key) propagates as a 500 so it
    // surfaces in logs instead of being mislabelled as session expiry.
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
  const numberFormat = (await getUserNumberFormat(session.user.id)) ?? "eu";
  const validated = validateRows(
    parsed.rows,
    args.mapping,
    importer,
    orgId,
    numberFormat,
    amountMessages(t),
  );

  // A numbered invoice or credit note is imported whole or not at all, and a
  // row the user unticked is never imported. Settle after every step that can
  // block a row, so a document refused before the contact step makes no stub
  // contact and no lines. A document the database refuses later keeps the
  // stub contact made for it.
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

  const { refusedKeys, ...result } = await runImport({
    orgId,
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
              nextExpenseNumbers(orgId, count, tx as ExpenseTx),
          }
        : undefined,
    rowRefusedMessage: t("errorRowRefused"),
    fileRows: parsed.rows,
  });
  result.skippedByUser += unticked;

  await addDocumentLines(args.entityKey, orgId, resolved, refusedKeys);

  await recordActivity({
    orgId,
    entityType: ENTITY_TYPE.IMPORT,
    entityId: orgId,
    userId: session.user.id,
    type: ACTIVITY_TYPE.IMPORT_RUN_COMPLETED,
    payload: {
      entity: args.entityKey,
      created: result.created,
      skippedDup: result.skippedDup,
      skippedByUser: result.skippedByUser,
      failed: result.failed,
    },
  });

  log.info("import committed", {
    orgId,
    entityKey: args.entityKey,
    ...result,
  });

  revalidatePath(`/${args.entityKey}`);
  // Delete only on the success path — if anything above this point
  // throws (line-item insert failure, recordActivity outage), the
  // raw CSV stays in storage so the user can retry. The TTL sweep
  // (cleanup-temp-files, 24h) catches files left behind by exceptions
  // that the user never retries.
  await deleteTempFile(storageKey);
  return { success: true, ...result };
}

// The runner saves headers only: the dedup on a shared key swallows later
// rows of a document, so their lines are added here (invoices, credit notes).
async function addDocumentLines(
  entityKey: string,
  orgId: string,
  resolved: RowResult<Record<string, unknown>>[],
  refusedKeys: string[],
): Promise<void> {
  if (entityKey !== "invoices" && entityKey !== "credit-notes") return;
  await insertLineItemsForHeaderImport(
    entityKey,
    orgId,
    resolved,
    new Set(refusedKeys),
  );
}

// Idempotent cleanup of an in-flight import's temp CSV. Called by
// the wizard's React useEffect cleanup when the user navigates away
// without committing. The beacon-on-beforeunload counterpart lives
// at /api/import/cleanup (Server Actions can't accept the beacon
// POST shape). No role-guard — the key shape pins the operation to
// the caller's own org prefix, so the worst-case impact is a user
// re-cleaning their own already-cleaned-up file.
export async function cleanupImport(args: { importId: string }) {
  const session = await getSession();
  if (!session) return { ok: false };
  // Match the role posture of the other import actions — bounded blast
  // radius (operates only on `${session.org.id}/imports/tmp/`) but
  // reserved to owners/admins for consistency.
  if (session.role !== "owner" && session.role !== "admin") {
    return { ok: false };
  }
  if (!isValidImportId(args.importId)) return { ok: false };
  const key = `${session.org.id}/imports/tmp/${args.importId}.csv`;
  await deleteTempFile(key);
  return { ok: true };
}

// Batch contact-name → id lookup for invoice/credit-note imports.
//
//   1. Build the unique-name set from ok rows.
//   2. SELECT existing contacts in one query.
//   3. For names that didn't resolve:
//      - If autoCreate is true → INSERT a stub contact (displayName +
//        vatNumber from the row, type=client, no email/phone). Stub
//        gets its own import_idempotency_key so re-importing the same
//        CSV reuses the auto-created contact instead of creating a
//        fresh one.
//      - If autoCreate is false → demote the row to "blocked" with a
//        clear "create the contact first" message.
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

  // Auto-create the missing ones. Use ON CONFLICT DO NOTHING on the
  // import_idempotency_key partial-unique index so a re-import of
  // the same CSV doesn't create duplicate stubs — the second run
  // just re-fetches the id below.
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

// Saves stub contacts in one statement. If the database refuses one (a name
// or VAT number longer than its column), saves them one at a time and returns
// the names it refused, so one bad contact does not fail the whole file.
// Other errors throw.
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

// Opportunistic parent-invoice link by invoiceNumber. Credit-note
// imports never AUTO-CREATE the parent — they just link if found.
// Rows whose `parentInvoiceNumber` is set but can't be resolved are
// kept (with __parentInvoiceId = undefined, so the column lands as
// NULL — standalone credit note).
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

// The import writes header tax_amount = 0 (the file has only a total), but
// the lines carry the real VAT. Reports read the header, so set it from the
// lines: tax_amount = sum of line tax, subtotal = total - tax_amount. Sums in
// cents so the header never drifts from the lines.
function sumTaxByHeader(
  rows: { id: string; taxAmount?: string | null }[],
): Map<string, string> {
  const cents = new Map<string, number>();
  for (const r of rows) {
    cents.set(
      r.id,
      (cents.get(r.id) ?? 0) + Math.round(Number(r.taxAmount ?? 0) * 100),
    );
  }
  return new Map([...cents].map(([id, c]) => [id, (c / 100).toFixed(2)]));
}

async function invoiceIdsWithLines(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: invoiceItems.invoiceId })
    .from(invoiceItems)
    .where(inArray(invoiceItems.invoiceId, ids));
  return new Set(rows.map((r) => r.id));
}

async function creditNoteIdsWithLines(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: creditNoteItems.creditNoteId })
    .from(creditNoteItems)
    .where(inArray(creditNoteItems.creditNoteId, ids));
  return new Set(rows.map((r) => r.id));
}

// Keeps only the headers that have no lines yet, so a re-import adds none.
async function headersWithoutLines(
  idByKey: Map<string, string>,
  idsWithLines: (ids: string[]) => Promise<Set<string>>,
): Promise<Map<string, string>> {
  const withLines = await idsWithLines([...idByKey.values()]);
  return new Map([...idByKey].filter(([, id]) => !withLines.has(id)));
}

// Inserts the line-item rows for invoice + credit-note imports.
// Called AFTER the header runImport step. Steps:
//   1. Group source rows by their natural key (invoiceNumber or
//      creditNoteNumber) — uses the descriptor-side helpers.
//   2. SELECT the header rows that landed (filtered by org + the
//      idempotency keys we sent in this run) so we can map
//      number → header id.
//   3. Bulk-INSERT one items row per source row, with line totals
//      computed via calculateLineTotal().
// On a re-import the headers already exist and already have lines, so
// lines are added only to headers that have none: the second run of the
// same file changes nothing, and a run that stopped before its lines were
// written gets them on the next run.
async function insertLineItemsForHeaderImport(
  entityKey: "invoices" | "credit-notes",
  orgId: string,
  rows: RowResult<Record<string, unknown>>[],
  // Keys of documents with a refused row: imported whole or not at all.
  refusedKeys: Set<string>,
): Promise<void> {
  const okRows = rows
    .filter(
      (
        r,
      ): r is
        | Extract<typeof r, { kind: "ok" }>
        | Extract<typeof r, { kind: "warning" }> =>
        (r.kind === "ok" || r.kind === "warning") &&
        !refusedKeys.has(r.idempotencyKey),
    )
    .map((r) => r.data);

  if (okRows.length === 0) return;

  // Match headers by import_idempotency_key — works for both
  // numbered and empty-number rows, since the engine sets the key on
  // every insert. Compute the key inline using the descriptor's
  // idempotencyKeyParts fn so it matches what the runner used.
  const importer = getImporter(entityKey);
  const keysByGroup = new Map<string, string>(); // group-natural-key → idempotency-key
  function keyForGroup(g: { header: Record<string, unknown> }): string {
    return computeIdempotencyKey(
      importer.idempotencyKeyParts(g.header as never, orgId),
    );
  }

  if (entityKey === "invoices") {
    const grouped = groupRowsByInvoice(
      okRows as unknown as Parameters<typeof groupRowsByInvoice>[0],
    );
    for (const g of grouped) {
      keysByGroup.set(
        g.header.invoiceNumber ?? `__group_${grouped.indexOf(g)}`,
        keyForGroup(g),
      );
    }
    const headerRows = await db
      .select({
        id: invoices.id,
        importIdempotencyKey: invoices.importIdempotencyKey,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.orgId, orgId),
          inArray(
            invoices.importIdempotencyKey,
            Array.from(keysByGroup.values()),
          ),
        ),
      );
    const keyToId = await headersWithoutLines(
      new Map(
        headerRows
          .filter((h): h is { id: string; importIdempotencyKey: string } =>
            Boolean(h.importIdempotencyKey),
          )
          .map((h) => [h.importIdempotencyKey, h.id]),
      ),
      invoiceIdsWithLines,
    );

    const itemRows: (typeof invoiceItems.$inferInsert)[] = [];
    for (const g of grouped) {
      const idempotencyKey = keyForGroup(g);
      const invoiceId = keyToId.get(idempotencyKey);
      if (!invoiceId) continue; // header was a duplicate, or already has lines
      let sortOrder = 0;
      for (const line of g.lines) {
        const totals = calculateLineTotal({
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          taxRate: line.taxRate,
          usesInclusiveTax: false,
        });
        itemRows.push({
          invoiceId,
          sortOrder: sortOrder++,
          name: line.itemName,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          unit: line.unit ?? null,
          taxCategory: "standard",
          taxRate: line.taxRate,
          taxAmount: totals.taxAmount,
          lineTotal: totals.lineTotal,
        });
      }
    }
    if (itemRows.length > 0) {
      await db.insert(invoiceItems).values(itemRows);
      const taxes = sumTaxByHeader(
        itemRows.map((r) => ({ id: r.invoiceId, taxAmount: r.taxAmount })),
      );
      for (const [id, tax] of taxes) {
        await db
          .update(invoices)
          .set({
            taxAmount: tax,
            subtotal: sql`${invoices.total}::numeric - ${tax}::numeric`,
          })
          .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)));
      }
    }
    return;
  }

  // entityKey === "credit-notes"
  const grouped = groupRowsByCreditNote(
    okRows as unknown as Parameters<typeof groupRowsByCreditNote>[0],
  );
  for (const g of grouped) {
    keysByGroup.set(
      g.header.creditNoteNumber ?? `__group_${grouped.indexOf(g)}`,
      keyForGroup(g),
    );
  }
  const headerRows = await db
    .select({
      id: creditNotes.id,
      importIdempotencyKey: creditNotes.importIdempotencyKey,
    })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.orgId, orgId),
        inArray(
          creditNotes.importIdempotencyKey,
          Array.from(keysByGroup.values()),
        ),
      ),
    );
  const keyToId = await headersWithoutLines(
    new Map(
      headerRows
        .filter((h): h is { id: string; importIdempotencyKey: string } =>
          Boolean(h.importIdempotencyKey),
        )
        .map((h) => [h.importIdempotencyKey, h.id]),
    ),
    creditNoteIdsWithLines,
  );

  const itemRows: (typeof creditNoteItems.$inferInsert)[] = [];
  for (const g of grouped) {
    const idempotencyKey = keyForGroup(g);
    const creditNoteId = keyToId.get(idempotencyKey);
    if (!creditNoteId) continue;
    let sortOrder = 0;
    for (const line of g.lines) {
      const totals = calculateLineTotal({
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        taxRate: line.taxRate,
        usesInclusiveTax: false,
      });
      itemRows.push({
        creditNoteId,
        sortOrder: sortOrder++,
        name: line.itemName,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        unit: line.unit ?? null,
        taxCategory: "standard",
        taxRate: line.taxRate,
        taxAmount: totals.taxAmount,
        lineTotal: totals.lineTotal,
      });
    }
  }
  if (itemRows.length > 0) {
    await db.insert(creditNoteItems).values(itemRows);
    const taxes = sumTaxByHeader(
      itemRows.map((r) => ({ id: r.creditNoteId, taxAmount: r.taxAmount })),
    );
    for (const [id, tax] of taxes) {
      await db
        .update(creditNotes)
        .set({
          taxAmount: tax,
          subtotal: sql`${creditNotes.total}::numeric - ${tax}::numeric`,
        })
        .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId)));
    }
  }
}

// Server-rendered sample CSV — header row only, derived from the
// descriptor's fields list. Required fields come first.
export async function getSampleCsv(entityKey: string): Promise<string> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  ensureOwnerOrAdmin(session.role);

  const importer = getImporter(entityKey);
  const required = importer.fields.filter((f) => f.required).map((f) => f.name);
  const optional = importer.fields
    .filter((f) => !f.required)
    .map((f) => f.name);
  return [...required, ...optional].join(",") + "\n";
}

export async function getAiSuggestions(
  entityKey: string,
  input: AiSuggestionsInput,
): Promise<AiSuggestion[]> {
  const session = await getSession();
  if (!session) return [];
  if (session.role !== "owner" && session.role !== "admin") return [];

  const parsed = aiSuggestionsInputSchema.safeParse({ ...input, entityKey });
  if (!parsed.success) {
    const t = await getTranslations("import");
    throw new Error(t("errorInvalidAiInput"));
  }

  const importer = getImporter(parsed.data.entityKey);

  // The organisation's AI switch overrides a deployment key, as in mail
  // reading: off means no suggestions. No settings row: the key applies.
  const settings = await getAiSettings(session.org.id);
  if (settings && !settings.enabled) return [];

  const aiSecrets = await getAiSettingsSecret(session.org.id, "extraction");
  if (!aiSecrets?.apiKey) return [];

  return getAiColumnMatches({
    apiKey: aiSecrets.apiKey,
    baseUrl: aiSecrets.baseUrl,
    model: aiSecrets.model,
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
}
