import type { Db } from "@opentab/db";
import { DocumentConflictError } from "@/lib/books";
import { createLogger } from "@/lib/logging";
import { buildErrorCsv } from "../core/runner";
import type { ImportRunResult, RowResult } from "../core/types";
import {
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
  type ContactIndex,
} from "./contacts";
import { groupSaleRows, type SaleGroup } from "./group";
import { saleImportKey, type SaleKind } from "./input";
import { saleRefusal } from "./refusal";
import { writeSale, type SaleWritten } from "./write";

const log = createLogger("import:sales");

export interface SalesImport {
  orgId: string;
  kind: SaleKind;
  // Validated, settled; resolveRates gave them __exchangeRate, currencyCode.
  rows: RowResult<Record<string, unknown>>[];
  // Row n of the file is fileRows[n - 2].
  fileRows: Record<string, string>[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
  // Texts of the "import" messages.
  t: (key: string, values?: Record<string, string>) => string;
}

interface ErrorRow {
  rowNumber: number;
  messages: string[];
  raw: Record<string, string>;
}

/** Writes one group in its own transaction, retrying once on a duplicate. */
async function writeOne(
  db: Db,
  input: SalesImport,
  index: ContactIndex,
  group: SaleGroup,
  key: string,
  errors: ErrorRow[],
): Promise<"created" | "exists" | "stop"> {
  const write = (tx: Db) =>
    writeSale(tx, {
      orgId: input.orgId,
      kind: input.kind,
      group,
      key,
      exchangeRate: String(group.header.__exchangeRate),
      pricesIncludeTax: input.pricesIncludeTax,
      createContacts: input.createContacts,
      index,
    });
  const fail = (e: unknown): "stop" | "refused" => {
    const refusal = saleRefusal(e);
    if (refusal === null) {
      const err = e as Error & { code?: string; cause?: { code?: string } };
      log.error("import sales stopped", {
        orgId: input.orgId,
        kind: input.kind,
        name: err.name,
        code: err.code ?? err.cause?.code,
      });
      return "stop";
    }
    const message = input.t(refusal.key, refusal.values);
    for (const rowNumber of group.rowNumbers)
      errors.push({
        rowNumber,
        messages: [message],
        raw: input.fileRows[rowNumber - 2] ?? {},
      });
    return "refused";
  };
  let written: SaleWritten;
  try {
    written = await db.transaction(write);
  } catch (e) {
    if (!(e instanceof DocumentConflictError) || e.code !== "duplicate")
      return fail(e);
    try {
      written = await db.transaction(write);
    } catch (retry) {
      return fail(retry);
    }
  }
  if (written.added) indexContact(index, written.added);
  return written.outcome;
}

/** Imports a whole file of invoices or credit notes one document per transaction, so a refused one does not undo the others. */
export async function importSales(
  db: Db,
  input: SalesImport,
): Promise<ImportRunResult & { stopped: boolean }> {
  const { orgId, kind } = input;
  const errors: ErrorRow[] = [];
  const kept: { rowNumber: number; data: Record<string, unknown> }[] = [];
  for (const row of input.rows) {
    if (row.kind === "blocked") {
      const { rowNumber, messages, raw } = row;
      errors.push({ rowNumber, messages, raw });
    } else kept.push(row);
  }
  const index = await loadContactIndex(db, orgId);
  const clients = kept.map((row) => ({
    name: String(row.data.contactName),
    taxId: row.data.contactVatNumber as string | undefined,
  }));
  noteSeveralTaxIds(index, clients);
  const groups = groupSaleRows(
    kept,
    kind === "invoice" ? "invoiceNumber" : "creditNoteNumber",
  );
  const nthOf = new Map<string, number>();
  let created = 0,
    skippedDup = 0,
    stopped = false;
  for (const group of groups) {
    const base = saleImportKey(orgId, kind, group, 0);
    const nth = nthOf.get(base) ?? 0;
    nthOf.set(base, nth + 1);
    const key = saleImportKey(orgId, kind, group, nth);
    const outcome = await writeOne(db, input, index, group, key, errors);
    if (outcome === "stop") {
      stopped = true;
      break;
    }
    if (outcome === "created") created += 1;
    else skippedDup += 1;
  }
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  const failed = errors.length;
  const summary = { orgId, kind, created, skippedDup, failed, stopped };
  log.info("import sales finished", summary);
  return {
    created,
    skippedDup,
    skippedByUser: 0,
    failed,
    errorCsv: failed > 0 ? buildErrorCsv(errors) : null,
    stopped,
  };
}
