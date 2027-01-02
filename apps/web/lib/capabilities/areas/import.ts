import { z } from "zod";
import { orgCurrencyOf } from "@/lib/books";
import { contacts } from "@opentab/db/schema";
import { recordActivityInTx } from "@/lib/activities";
import { addImportedTaxFields } from "@/lib/contacts";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { getFile, isMissingFileError } from "@/lib/storage";
import {
  getImporter,
  IMPORT_ID_REGEX,
  importBills,
  importSales,
  loadContactIndex,
  parseCsv,
  planBatch,
  previewContacts,
  resolveExpenseRows,
  runImport,
  SALE_KINDS,
  settleRows,
  takeContactName,
  type ImportBatch,
  type OrgWork,
  type RunCounts,
} from "@/lib/import";
import { createLogger } from "@/lib/logging";
import { inOrg, lockOrgWork } from "@/lib/tenancy";
import { NUMBER_FORMATS } from "@/lib/validation";
import type { HandlerContext } from "../core/context";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { reasonError } from "../core/errors";

const log = createLogger("capabilities:import");

export const importEntity = defineEntity({
  name: "import",
  title: "Import",
  description: "A CSV file of contacts, invoices, credit notes or expenses.",
  singleton: false,
});

const input = z.strictObject({
  entityKey: z.enum(["contacts", "invoices", "credit-notes", "expenses"]),
  importId: z.string().regex(IMPORT_ID_REGEX),
  // The field each column of the file maps to.
  mapping: z.record(z.string(), z.string().nullable()),
  skippedByUser: z.array(z.int().min(2)),
  createContacts: z.boolean(),
  pricesIncludeTax: z.boolean(),
  numberFormat: z.enum(NUMBER_FORMATS),
  // `nextRow` of the call before.
  afterRow: z.int().min(2).optional(),
});

const output = z.object({
  created: z.int(),
  skippedDup: z.int(),
  skippedByUser: z.int(),
  refused: z.array(
    z.object({
      row: z.int(),
      cells: z.record(z.string(), z.string()),
      messages: z.array(
        z.object({
          key: z.string(),
          values: z
            .record(z.string(), z.union([z.string(), z.number()]))
            .optional(),
          column: z.string().optional(),
        }),
      ),
    }),
  ),
  // Rows without a number whose draft was there already.
  existingDraftRows: z.array(z.int()),
  nextRow: z.int().nullable(),
});

async function readFile(orgId: string, importId: string) {
  let buffer: Buffer;
  try {
    buffer = await getFile(`${orgId}/imports/tmp/${importId}.csv`);
  } catch (e) {
    // Only a missing file counts as expired; a storage failure stays one.
    if (!isMissingFileError(e)) throw e;
    throw reasonError(
      "not_found",
      "The uploaded file has expired. Upload it again.",
      "import_file_expired",
    );
  }
  try {
    return (await parseCsv(buffer)).rows;
  } catch {
    throw reasonError(
      "invalid_input",
      "The file cannot be read as CSV.",
      "import_file_unreadable",
    );
  }
}

/** One row per contact, with its tax fields, on the command's transaction. */
async function importContacts(
  ctx: HandlerContext,
  batch: ImportBatch,
): Promise<RunCounts> {
  const { orgId } = ctx.principal;
  // One contact per name, whatever the spelling: the others are duplicates.
  const index = await loadContactIndex(ctx.db, orgId);
  const rows = batch.rows.filter(
    (r) =>
      r.kind === "blocked" ||
      takeContactName(
        index,
        String(r.data.displayName),
        String(r.data.vatNumber ?? ""),
      ),
  );
  const done = await runImport({
    db: ctx.db,
    orgId,
    descriptor: getImporter("contacts"),
    rows,
    fileRows: batch.fileRows,
    table: contacts,
    buildInsert: (row) => ({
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
    }),
    afterInsert: (db, landed, values) =>
      addImportedTaxFields(db, orgId, ctx.org.countryCode, landed, values),
  });
  const known = batch.rows.length - rows.length;
  return { ...done, skippedDup: done.skippedDup + known };
}

async function writeBatch(
  ctx: HandlerContext,
  request: z.output<typeof input>,
  batch: ImportBatch,
): Promise<RunCounts & { existingDraftRows?: number[] }> {
  const { orgId } = ctx.principal;
  // A savepoint per document: a refused one does not undo the others.
  const work: OrgWork = (fn) => ctx.db.transaction(fn);
  const kind = SALE_KINDS[request.entityKey];
  if (kind) {
    return importSales(work, {
      orgId,
      kind,
      rows: batch.rows,
      fileRows: batch.fileRows,
      plan: batch.sales!,
      createContacts: request.createContacts,
      pricesIncludeTax: request.pricesIncludeTax,
    });
  }
  if (request.entityKey === "expenses") {
    const rows = await resolveExpenseRows(
      ctx.db,
      orgId,
      ctx.org.countryCode,
      batch.rows,
    );
    return importBills(work, { orgId, rows, fileRows: batch.fileRows });
  }
  return importContacts(ctx, batch);
}

export const importRecords = defineCapability({
  name: "import_records",
  entity: "import",
  operation: "act",
  action: "import_records",
  target: "entity",
  effect: "write",
  title: "Import records",
  description:
    "Imports the next documents of an uploaded CSV file, at most 200 a call (50 bills). Call again with nextRow until it is null.",
  input,
  output,
  risk: "R2",
  permission: "settings.manage",
  surfaces: ["web"],
  audit: (i) => ({ entityId: i.importId }),
  // A credit note changes the open amount of the invoice it names.
  revalidate: ({ entityKey }) =>
    SALE_KINDS[entityKey]
      ? [
          { path: "/invoices", layout: true },
          { path: "/credit-notes", layout: true },
        ]
      : [`/${entityKey}`],
  // The file and the rates of this call, read before the transaction opens.
  prepare: async (request, orgId) => {
    const fileRows = await readFile(orgId, request.importId);
    const currency = await inOrg({ orgId }, (db) => orgCurrencyOf(db, orgId));
    return planBatch({ ...request, orgId }, fileRows, currency.toUpperCase());
  },
  handler: async (ctx, request, batch) => {
    const { orgId } = ctx.principal;
    // Imports of one company take turns, batch by batch: two files that create
    // the same new clients in opposite order would deadlock.
    await lockOrgWork(ctx.db, "import", orgId);
    const done = await writeBatch(ctx, request, batch);
    const counts = {
      created: done.created,
      skippedDup: done.skippedDup,
      skippedByUser: batch.skippedByUser,
    };
    await recordActivityInTx(ctx.db, {
      orgId,
      entityType: ENTITY_TYPE.IMPORT,
      entityId: orgId,
      userId: ctx.principal.userId,
      type: ACTIVITY_TYPE.IMPORT_RUN_COMPLETED,
      payload: {
        entity: request.entityKey,
        ...counts,
        failed: done.refused.length,
      },
    });
    // Counters only: refused rows carry names and tax IDs.
    log.info("import batch committed", {
      orgId,
      entityKey: request.entityKey,
      ...counts,
      failed: done.refused.length,
    });
    return {
      ...counts,
      refused: done.refused,
      existingDraftRows: done.existingDraftRows ?? [],
      nextRow: batch.nextRow,
    };
  },
});

/** Lines the review step shows; `total` says how many there are. */
const PREVIEW_LINES = 50;

export const previewImportContacts = defineCapability({
  name: "preview_import_contacts",
  entity: "import",
  operation: "act",
  action: "preview_import_contacts",
  target: "entity",
  effect: "read",
  title: "Preview the contacts of an import",
  description:
    "Which spellings of an uploaded file will use which saved contact, and which rows a contact will refuse. Reads only.",
  input: input.omit({ afterRow: true }),
  output: z.object({
    lines: z.array(
      z.object({
        key: z.string(),
        values: z
          .record(z.string(), z.union([z.string(), z.number()]))
          .optional(),
      }),
    ),
    total: z.int(),
  }),
  risk: "R0",
  permission: "settings.manage",
  surfaces: ["web"],
  prepare: async (request, orgId) => {
    const fileRows = await readFile(orgId, request.importId);
    const currency = await inOrg({ orgId }, (db) => orgCurrencyOf(db, orgId));
    const plan = { ...request, orgId };
    return settleRows(plan, fileRows, currency.toUpperCase()).rows;
  },
  handler: async (ctx, request, rows) => {
    const lines = await previewContacts(ctx.db, {
      ...request,
      orgId: ctx.principal.orgId,
      rows,
    });
    return { lines: lines.slice(0, PREVIEW_LINES), total: lines.length };
  },
});
