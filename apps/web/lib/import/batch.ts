// One call of an import: which rows of the file it writes, and what has to be
// looked up before the transaction opens.
import { validateRows } from "./core/validator";
import {
  documentNumbers,
  documentSettler,
  DOCUMENT_NUMBER_FIELD,
} from "./core/documents";
import { oversizedDocumentBlocker } from "./core/document-limits";
import type { RowResult } from "./core/types";
import { getImporter } from "./importers";
import { resolveRates } from "./resolve-rates";
import { supplierNames, type SupplierName } from "./bills/supplier";
import { planSales } from "./sales";
import type { SalesPlan } from "./sales/run";
import type { SaleKind } from "./sales/input";
import type { NumberFormat } from "@/lib/validation";

type Row = RowResult<Record<string, unknown>>;

/**
 * The most documents one call writes; a row of a contacts file is one. Fewer bills: they
 * hold the organisation's turn until the call ends, and others wait 10 s for it.
 */
const batchSize = (entityKey: string) => (entityKey === "expenses" ? 50 : 200);

export const SALE_KINDS: Partial<Record<string, SaleKind>> = {
  invoices: "invoice",
  "credit-notes": "credit_note",
};

// The column whose day decides the exchange rate of a row.
const DATE_FIELD: Partial<Record<string, string>> = {
  invoices: "issueDate",
  "credit-notes": "issueDate",
  expenses: "expenseDate",
};

function cutBatch(
  rows: Row[],
  numbers: Map<number, string | undefined>,
  afterRow: number,
  size: number,
): { taken: Set<number>; nextRow: number | null } {
  const documents = new Map<string | number, number[]>();
  for (const { rowNumber } of rows) {
    const key = numbers.get(rowNumber) ?? rowNumber;
    const members = documents.get(key);
    if (members) members.push(rowNumber);
    else documents.set(key, [rowNumber]);
  }
  const left = [...documents.values()].filter((d) => d[0] > afterRow);
  const batch = left.slice(0, size);
  return {
    taken: new Set(batch.flat()),
    nextRow: left.length > batch.length ? batch[batch.length - 1][0] : null,
  };
}

const withCurrency = (rows: Row[], currency: string): Row[] =>
  rows.map((r) =>
    r.kind === "blocked" || r.data.currencyCode
      ? r
      : { ...r, data: { ...r.data, currencyCode: currency } },
  );

export interface ImportRequest {
  orgId: string;
  entityKey: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  numberFormat: NumberFormat;
  afterRow?: number;
}

export interface ImportBatch {
  // The rows this call writes or refuses.
  rows: Row[];
  fileRows: Record<string, string>[];
  skippedByUser: number;
  nextRow: number | null;
  sales?: SalesPlan;
  // The suppliers of the whole expense file, not only of this call.
  suppliers?: SupplierName[];
}

/** The rows the import would write or refuse, before any rate is asked. */
export function settleRows(
  request: Omit<ImportRequest, "afterRow">,
  fileRows: Record<string, string>[],
  orgCurrency: string,
) {
  const { orgId, entityKey, mapping } = request;
  const validated: Row[] = validateRows(
    fileRows,
    mapping,
    getImporter(entityKey),
    orgId,
    request.numberFormat,
  );
  // A numbered document imports whole or not at all. Settle after every
  // blocking step, so a refusal leaves no stub.
  const settleDocuments = documentSettler(
    entityKey,
    fileRows,
    mapping,
    new Set(request.skippedByUser),
  );
  const limitDocuments = oversizedDocumentBlocker(entityKey, fileRows, mapping);
  const settle = (rows: Row[]) => limitDocuments(settleDocuments(rows));
  const dateField = DATE_FIELD[entityKey];
  const settled = settle(validated);
  // An empty currency cell is the organisation's: a document that mixes it with
  // another is refused, and the import key holds it.
  const rows = dateField ? settle(withCurrency(settled, orgCurrency)) : settled;

  return { validated, rows, settle };
}

/**
 * Reads the whole file, so grouping and import keys never depend on the batch.
 * Never call it inside a transaction: the rate service is called here.
 */
export async function planBatch(
  request: ImportRequest,
  fileRows: Record<string, string>[],
  orgCurrency: string,
): Promise<ImportBatch> {
  const { orgId, entityKey, mapping } = request;
  const { validated, rows, settle } = settleRows(
    request,
    fileRows,
    orgCurrency,
  );
  const dateField = DATE_FIELD[entityKey];
  const numberField = DOCUMENT_NUMBER_FIELD[entityKey];
  const numbers = numberField
    ? documentNumbers(fileRows, mapping, numberField)
    : new Map<number, string | undefined>();
  const { taken, nextRow } = cutBatch(
    validated,
    numbers,
    request.afterRow ?? 0,
    batchSize(entityKey),
  );
  const inBatch = rows.filter((r) => taken.has(r.rowNumber));
  const priced = dateField
    ? settle(await resolveRates(orgCurrency, inBatch, fileRows, dateField))
    : inBatch;
  const kind = SALE_KINDS[entityKey];
  return {
    rows: priced,
    fileRows,
    skippedByUser: taken.size - inBatch.length,
    nextRow,
    sales: kind && planSales(orgId, kind, rows),
    suppliers: entityKey === "expenses" ? supplierNames(rows) : undefined,
  };
}
