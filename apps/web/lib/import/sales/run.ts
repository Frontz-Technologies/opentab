import { createLogger } from "@/lib/logging";
import {
  ImportStopped,
  writeImportDocument,
  type OrgWork,
} from "../core/document-run";
import type {
  RefusedRow,
  RowResult,
  RunCounts,
  SkippedRow,
} from "../core/types";
import { skippedRow } from "../core/types";
import {
  indexContact,
  loadContactIndex,
  noteSeveralTaxIds,
  type ContactIndex,
} from "./contacts";
import { groupSaleRows, type SaleGroup } from "./group";
import { saleImportKey, type SaleKind } from "./input";
import { saleRefusal } from "./refusal";
import {
  addNumber,
  loadNumberIndex,
  writeSale,
  type NumberIndex,
  type SaleWritten,
} from "./write";

const log = createLogger("import:sales");

export type { OrgWork };

export interface SalesImport {
  orgId: string;
  kind: SaleKind;
  // Validated, settled; resolveRates gave them __exchangeRate, currencyCode.
  rows: RowResult<Record<string, unknown>>[];
  // Row n of the file is fileRows[n - 2].
  fileRows: Record<string, string>[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
  // Of the whole file, so that no key depends on which rows this call writes.
  plan: SalesPlan;
}

export interface SalesPlan {
  // The import key of each document, by its first row.
  keys: ReadonlyMap<number, string>;
  clients: { name: string; taxId?: string }[];
}

const numberFieldOf = (kind: SaleKind) =>
  kind === "invoice" ? "invoiceNumber" : "creditNoteNumber";

const keptRows = (rows: SalesImport["rows"]) =>
  rows.flatMap((r) =>
    r.kind === "blocked" ? [] : [{ rowNumber: r.rowNumber, data: r.data }],
  );

/** What the whole file says about its documents and clients. */
export function planSales(
  orgId: string,
  kind: SaleKind,
  rows: SalesImport["rows"],
): SalesPlan {
  const kept = keptRows(rows);
  const nthOf = new Map<string, number>();
  const keys = new Map<number, string>();
  for (const group of groupSaleRows(kept, numberFieldOf(kind))) {
    const base = saleImportKey(orgId, kind, group, 0);
    const nth = nthOf.get(base) ?? 0;
    nthOf.set(base, nth + 1);
    keys.set(group.rowNumbers[0], saleImportKey(orgId, kind, group, nth));
  }
  const clients = kept.map((row) => ({
    name: String(row.data.contactName),
    taxId: row.data.contactVatNumber as string | undefined,
  }));
  return { keys, clients };
}

/** Writes one group in its own transaction. */
async function writeOne(
  work: OrgWork,
  input: SalesImport,
  index: ContactIndex,
  numbers: NumberIndex,
  invoices: NumberIndex,
  group: SaleGroup,
  key: string,
  refused: RefusedRow[],
): Promise<"created" | "exists" | "refused"> {
  const done = await writeImportDocument<SaleWritten>({
    work,
    write: (tx) =>
      writeSale(tx, {
        orgId: input.orgId,
        kind: input.kind,
        group,
        key,
        exchangeRate: String(group.header.__exchangeRate),
        rateBase: group.header.__rateBase
          ? String(group.header.__rateBase)
          : undefined,
        pricesIncludeTax: input.pricesIncludeTax,
        createContacts: input.createContacts,
        index,
        numbers,
        invoices,
      }),
    refusal: (e) => {
      const refusal = saleRefusal(e, group);
      return refusal && { key: refusal.key, values: refusal.values };
    },
    onDuplicate: async () => {
      numbers.clear();
      for (const [n, saved] of await work((db) =>
        loadNumberIndex(db, input.orgId, input.kind),
      ))
        numbers.set(n, saved);
    },
    context: { orgId: input.orgId, kind: input.kind },
  });
  if (done.kind === "stop") throw new ImportStopped();
  if (done.kind === "refused") {
    for (const row of group.rowNumbers)
      refused.push({
        row,
        cells: input.fileRows[row - 2] ?? {},
        messages: [done.message],
      });
    return "refused";
  }
  const { added, saved, outcome } = done.value;
  if (added) indexContact(index, added);
  if (saved) addNumber(numbers, saved);
  return outcome;
}

/** Imports invoices or credit notes one document per savepoint, so a refused one does not undo the others. */
export async function importSales(
  work: OrgWork,
  input: SalesImport,
): Promise<RunCounts & { existingDraftRows: number[] }> {
  const { orgId, kind, plan } = input;
  const refused: RefusedRow[] = [];
  for (const row of input.rows) {
    if (row.kind !== "blocked") continue;
    const { rowNumber, messages, raw } = row;
    refused.push({ row: rowNumber, cells: raw, messages });
  }
  const noInvoices: NumberIndex = new Map();
  const { index, numbers, invoices } = await work(async (db) => ({
    index: await loadContactIndex(db, orgId),
    numbers: await loadNumberIndex(db, orgId, kind),
    invoices:
      kind === "credit_note"
        ? await loadNumberIndex(db, orgId, "invoice")
        : noInvoices,
  }));
  noteSeveralTaxIds(index, plan.clients);
  const groups = groupSaleRows(keptRows(input.rows), numberFieldOf(kind));
  let created = 0;
  const skipped: SkippedRow[] = [];
  const existingDraftRows: number[] = [];
  for (const group of groups) {
    const key = plan.keys.get(group.rowNumbers[0]);
    if (key === undefined) throw new Error("No import key for a document");
    const outcome = await writeOne(
      work,
      input,
      index,
      numbers,
      invoices,
      group,
      key,
      refused,
    );
    if (outcome === "created") created += 1;
    else if (outcome === "exists") {
      // One entry per document, at its first row.
      skipped.push(skippedRow(group.rowNumbers[0]));
      if (group.number === null) existingDraftRows.push(...group.rowNumbers);
    }
  }
  refused.sort((a, b) => a.row - b.row);
  existingDraftRows.sort((a, b) => a - b);
  log.info("import sales finished", {
    orgId,
    kind,
    created,
    skipped: skipped.length,
    failed: refused.length,
  });
  return { created, skipped, refused, existingDraftRows };
}
