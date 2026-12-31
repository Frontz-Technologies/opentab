"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN } from "@/lib/permissions";
import { db } from "@/lib/db";
import { addImportedTaxFields, organisationCountry } from "@/lib/contacts";
import {
  getImportTempFile,
  deleteTempFile,
  isMissingFileError,
} from "@/lib/expenses/file-storage";
import { parseCsv } from "@/lib/import/core/parser";
import { isValidImportId } from "@/lib/import/import-id";
import { contacts } from "@opentab/db/schema";
import { recordActivity } from "@/lib/activities/record";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { createLogger } from "@/lib/logging";
import { getImporter } from "@/lib/import/importers";
import { oversizedDocumentBlocker, runImport } from "@/lib/import/core/runner";
import { getTranslations } from "next-intl/server";
import { validateRows } from "@/lib/import/core/validator";
import { getUserNumberFormat } from "@/app/(app)/documents/user-number-format";
import {
  buildErrorCsv,
  type ImportTranslator,
} from "@/lib/import/core/error-csv";
import { documentSettler } from "@/lib/import";
import { commitBills } from "./import-bills";
import { commitSales, SALE_KINDS } from "./import-sales";

import type { ImportRunResult, RowResult } from "@/lib/import/core/types";
import type { PgTable } from "drizzle-orm/pg-core";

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

const TABLE_BY_ENTITY: Record<string, PgTable> = {
  contacts,
};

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
): (rows: CommitRows) => CommitRows {
  const settleDocuments = documentSettler(
    args.entityKey,
    fileRows,
    args.mapping,
    new Set(args.skippedByUser),
  );
  const limitDocuments = oversizedDocumentBlocker(
    args.entityKey,
    fileRows,
    args.mapping,
  );
  return (rows) => limitDocuments(settleDocuments(rows));
}

function refusedCommit(error: string = FORBIDDEN) {
  return {
    created: 0,
    skippedDup: 0,
    skippedByUser: 0,
    failed: 0,
    errorCsv: null,
    ok: false as const,
    error,
  };
}

export async function commitImport(args: CommitArgs) {
  const principal = await authorize("settings.manage");
  if (!principal) return refusedCommit();

  const orgId = principal.orgId;
  const importer = getImporter(args.entityKey);

  if (!isValidImportId(args.importId)) {
    return refusedCommit("Invalid import session — please re-upload the file.");
  }

  const storageKey = `${orgId}/imports/tmp/${args.importId}.csv`;

  let buffer: Buffer;
  try {
    buffer = await getImportTempFile(storageKey);
  } catch (err) {
    // Only a genuinely missing file counts as expired; S3 5xx, IAM, network and
    // malformed-key errors propagate as 500.
    if (!isMissingFileError(err)) throw err;
    return refusedCommit("Import session expired — please re-upload the file.");
  }

  let parsed;
  try {
    parsed = await parseCsv(buffer);
  } catch (err) {
    return refusedCommit(
      err instanceof Error ? err.message : "Failed to parse CSV",
    );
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
  );

  // A numbered invoice or credit note imports whole or not at all. Settle after
  // every step that can block a row, so a refused document leaves no stub
  // contact or lines; a later DB refusal keeps the stub.
  const settle = buildSettle(args, parsed.rows);
  const settled = settle(validated);
  const unticked = validated.length - settled.length;

  const kind = SALE_KINDS[args.entityKey];
  const bills = args.entityKey === "expenses";
  // Both save one document per transaction.
  const documents = kind !== undefined || bills;
  const result: CommitOutcome = kind
    ? await commitSales({
        orgId,
        userId: principal.userId,
        kind,
        rows: settled,
        fileRows: parsed.rows,
        settle,
        createContacts: args.autoCreateToggles.contact !== false,
        pricesIncludeTax: args.pricesIncludeTax === true,
      })
    : bills
      ? await commitBills({
          orgId,
          userId: principal.userId,
          rows: settled,
          fileRows: parsed.rows,
        })
      : await commitRows(args, orgId, parsed.rows, settled);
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
    // The documents are saved already; the counts matter more.
    if (!documents) throw err;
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

  if (kind) {
    // A credit note changes the open amount of the invoice it names.
    revalidatePath("/invoices", "layout");
    revalidatePath("/credit-notes", "layout");
  } else {
    revalidatePath(`/${args.entityKey}`);
  }
  // Delete only on success so a thrown error leaves the CSV for retry; the 24h
  // TTL sweep catches files the user never retries.
  await deleteTempFile(storageKey);
  const { refused, ...counts } = result;
  const errorCsv = refused.length
    ? buildErrorCsv(refused, t as ImportTranslator)
    : null;
  return { success: true, ...counts, errorCsv };
}

// Contacts: resolve the rows and write them.
async function commitRows(
  args: CommitArgs,
  orgId: string,
  fileRows: Record<string, string>[],
  settled: CommitRows,
): Promise<CommitOutcome> {
  const orgCountryCode = await organisationCountry(db, orgId);
  return runImport({
    orgId,
    descriptor: getImporter(args.entityKey),
    rows: settled,
    skippedByUser: new Set<number>(),
    table: TABLE_BY_ENTITY[args.entityKey],
    buildInsert: buildInsertForEntity(args.entityKey, orgId),
    afterInsert:
      args.entityKey === "contacts"
        ? (exec, landed, values) =>
            addImportedTaxFields(exec, orgId, orgCountryCode, landed, values)
        : undefined,
    fileRows,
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
