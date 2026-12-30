"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { db } from "@/lib/db";
import { addImportedTaxFields, organisationCountry } from "@/lib/contacts";
import {
  storeImportTempFile,
  getImportTempFile,
  deleteTempFile,
  isMissingFileError,
} from "@/lib/expenses/file-storage";
import { parseCsv } from "@/lib/import/core/parser";
import { isValidImportId } from "@/lib/import/import-id";
import { contacts, expenses } from "@opentab/db/schema";
import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { getImporter } from "@/lib/import/importers";
import { oversizedDocumentBlocker, runImport } from "@/lib/import/core/runner";
import { getTranslations } from "next-intl/server";
import { validateRows } from "@/lib/import/core/validator";
import { getUserNumberFormat } from "@/app/(app)/documents/user-number-format";
import {
  getAiColumnMatches,
  type AiSuggestion,
} from "@/lib/import/core/ai-match";
import { getAiSettings, getAiSettingsSecret } from "@/lib/ai";
import { findAiLimitError, type AiLimitCode } from "@/lib/ai-usage";
import {
  aiSuggestionsInputSchema,
  type AiSuggestionsInput,
  type AmountMessages,
  documentSettler,
  resolveExpenseRows,
} from "@/lib/import";
import { commitSales, SALE_KINDS } from "./import-sales";

import { nextSequenceNumbers } from "@/lib/sequences";
import type { ImportRunResult, RowResult } from "@/lib/import/core/types";
import type { PgTable } from "drizzle-orm/pg-core";
import { StorageLimitError } from "@/lib/storage";

const log = createLogger("import-actions");

interface CommitArgs {
  entityKey: string;
  importId: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  autoCreateToggles: Record<string, boolean>;
  pricesIncludeTax?: boolean;
}

// What a commit returns; the sales run also reports where it stopped and the
// rows of drafts that already existed.
type CommitOutcome = ImportRunResult & {
  stoppedAtRow?: number | null;
  existingDraftRows?: number[];
};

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
  try {
    await storeImportTempFile(principal.orgId, importId, buffer, originalName);
  } catch (err) {
    if (err instanceof StorageLimitError) {
      return { ok: false, error: "demoStorage" };
    }
    throw err;
  }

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
        __vatNumber: row.vatNumber ?? null,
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

  const kind = SALE_KINDS[args.entityKey];
  const sales = kind !== undefined;
  const result: CommitOutcome = kind
    ? await commitSales({
        orgId,
        userId: principal.userId,
        kind,
        rows: settled,
        fileRows: parsed.rows,
        settle,
        t,
        createContacts: args.autoCreateToggles.contact !== false,
        pricesIncludeTax: args.pricesIncludeTax === true,
      })
    : await commitRows(args, orgId, parsed.rows, settled, t);
  result.skippedByUser += unticked;

  try {
    await recordActivity({
      orgId,
      entityType: ENTITY_TYPE.IMPORT,
      entityId: orgId,
      userId: principal.userId,
      type: ACTIVITY_TYPE.IMPORT_RUN_COMPLETED,
      payload: {
        entity: args.entityKey,
        created: result.created,
        skippedDup: result.skippedDup,
        skippedByUser: result.skippedByUser,
        failed: result.failed,
      },
    });
  } catch (err) {
    // The sales documents are saved already; the counts matter more.
    if (!sales) throw err;
    log.error("import activity not recorded", {
      orgId,
      entityKey: args.entityKey,
    });
  }

  // Counters only: refused rows carry names and tax IDs.
  log.info("import committed", {
    orgId,
    entityKey: args.entityKey,
    created: result.created,
    skippedDup: result.skippedDup,
    skippedByUser: result.skippedByUser,
    failed: result.failed,
  });

  if (sales) {
    // A credit note changes the open amount of the invoice it names.
    revalidatePath("/invoices", "layout");
    revalidatePath("/credit-notes", "layout");
  } else {
    revalidatePath(`/${args.entityKey}`);
  }
  // Delete only on success so a thrown error leaves the CSV for retry; the 24h
  // TTL sweep catches files the user never retries.
  await deleteTempFile(storageKey);
  return { success: true, ...result };
}

// Contacts and expenses: resolve the rows and write them.
async function commitRows(
  args: CommitArgs,
  orgId: string,
  fileRows: Record<string, string>[],
  settled: CommitRows,
  t: Awaited<ReturnType<typeof getTranslations<"import">>>,
): Promise<CommitOutcome> {
  const resolved =
    args.entityKey === "expenses"
      ? await resolveExpenseRows(
          orgId,
          settled,
          fileRows,
          (currency, base, date) => t("errorNoRate", { currency, base, date }),
        )
      : settled;

  const orgCountryCode = await organisationCountry(db, orgId);
  return runImport({
    orgId,
    descriptor: getImporter(args.entityKey),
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
    afterInsert:
      args.entityKey === "contacts"
        ? (exec, landed, values) =>
            addImportedTaxFields(exec, orgId, orgCountryCode, landed, values)
        : undefined,
    rowRefusedMessage: t("errorRowRefused"),
    fileRows,
  });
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
): Promise<AiSuggestion[] | { error: AiLimitCode }> {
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
    if (limit) return { error: limit.code };
    throw err;
  }
}
