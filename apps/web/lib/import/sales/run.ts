import { createLogger } from "@/lib/logging";
import { writeImportDocument, type OrgWork } from "../core/document-run";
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
  // Texts of the "import" messages.
  t: (key: string, values?: Record<string, string>) => string;
}

interface ErrorRow {
  rowNumber: number;
  messages: string[];
  raw: Record<string, string>;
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
  errors: ErrorRow[],
): Promise<"created" | "exists" | "refused" | "stop"> {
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
      return refusal && input.t(refusal.key, refusal.values);
    },
    failed: input.t("errorDocumentFailed", {}),
    onDuplicate: async () => {
      numbers.clear();
      for (const [n, saved] of await work((db) =>
        loadNumberIndex(db, input.orgId, input.kind),
      ))
        numbers.set(n, saved);
    },
    context: { orgId: input.orgId, kind: input.kind },
  });
  if (done.kind === "stop") return "stop";
  if (done.kind === "refused") {
    for (const rowNumber of group.rowNumbers)
      errors.push({
        rowNumber,
        messages: [done.message],
        raw: input.fileRows[rowNumber - 2] ?? {},
      });
    return "refused";
  }
  const { added, saved, outcome } = done.value;
  if (added) indexContact(index, added);
  if (saved) addNumber(numbers, saved);
  return outcome;
}

/** Imports a whole file of invoices or credit notes one document per transaction, so a refused one does not undo the others. */
export async function importSales(
  work: OrgWork,
  input: SalesImport,
): Promise<
  ImportRunResult & { stoppedAtRow: number | null; existingDraftRows: number[] }
> {
  const { orgId, kind } = input;
  const errors: ErrorRow[] = [];
  const kept: { rowNumber: number; data: Record<string, unknown> }[] = [];
  for (const row of input.rows) {
    if (row.kind === "blocked") {
      const { rowNumber, messages, raw } = row;
      errors.push({ rowNumber, messages, raw });
    } else kept.push(row);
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
    skippedDup = 0;
  let stoppedAtRow: number | null = null;
  const existingDraftRows: number[] = [];
  for (const group of groups) {
    const base = saleImportKey(orgId, kind, group, 0);
    const nth = nthOf.get(base) ?? 0;
    nthOf.set(base, nth + 1);
    const key = saleImportKey(orgId, kind, group, nth);
    const outcome = await writeOne(
      work,
      input,
      index,
      numbers,
      invoices,
      group,
      key,
      errors,
    );
    if (outcome === "stop") {
      stoppedAtRow = group.rowNumbers[0];
      break;
    }
    if (outcome === "created") created += 1;
    else if (outcome === "exists") {
      skippedDup += 1;
      if (group.number === null) existingDraftRows.push(...group.rowNumbers);
    }
  }
  errors.sort((a, b) => a.rowNumber - b.rowNumber);
  existingDraftRows.sort((a, b) => a - b);
  const failed = errors.length;
  const summary = {
    orgId,
    kind,
    created,
    skippedDup,
    failed,
    stopped: stoppedAtRow !== null,
  };
  log.info("import sales finished", summary);
  return {
    created,
    skippedDup,
    skippedByUser: 0,
    failed,
    errorCsv: failed > 0 ? buildErrorCsv(errors) : null,
    stoppedAtRow,
    existingDraftRows,
  };
}
