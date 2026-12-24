import { Money, computeDocument, sumAmounts } from "@/lib/books";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import type { RowResult } from "./types";

type Row = RowResult<Record<string, unknown>>;

export type TotalLine = {
  quantity: string;
  unitPrice: string;
  taxRate: string;
};
export type LineAmounts = { taxAmount: string; lineTotal: string };

const same = (a: string, b: string) => new Money(a).eq(new Money(b));

/**
 * The tax and total each line is saved with, and whether they add up to the
 * file's total. Two ways to add up are accepted: VAT rounded on every line
 * (what the app does for a document typed by hand), or VAT rounded once per
 * rate and the cents spread over the lines (what many tools do for a whole
 * document). Anything else (a discount, withholding tax, prices with VAT) does
 * not match: the lines are then the per-line ones and `linesTotal` says what
 * they add up to. Never guesses.
 */
export function documentAmounts(
  lines: TotalLine[],
  fileTotal: string,
  currency: string,
): { lines: LineAmounts[]; matches: boolean; linesTotal: string } {
  const perLine = lines.map((l) =>
    calculateLineTotal({ ...l, usesInclusiveTax: false }),
  );
  const perLineTotal = sumAmounts(perLine.map((l) => l.lineTotal));
  if (same(perLineTotal, fileTotal)) {
    return { lines: perLine, matches: true, linesTotal: perLineTotal };
  }
  const computed = computeDocument({
    currency,
    pricesIncludeTax: false,
    lines: lines.map((l, i) => ({
      position: i + 1,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxes: [{ taxType: "vat", categoryCode: null, rate: l.taxRate }],
    })),
  });
  if (same(computed.totals.taxInclusiveTotal, fileTotal)) {
    return {
      lines: computed.lines.map((l) => ({
        taxAmount: l.taxes[0].amount,
        lineTotal: sumAmounts([l.netAmount, l.taxes[0].amount]),
      })),
      matches: true,
      linesTotal: computed.totals.taxInclusiveTotal,
    };
  }
  return { lines: perLine, matches: false, linesTotal: perLineTotal };
}

/**
 * Thrown when the lines about to be saved do not add up to the header's total.
 * It carries the SQLSTATE of a check violation, so the import runner refuses
 * that document alone, as it does for any row the database refuses.
 */
export class DocumentTotalError extends Error {
  readonly code = "23514";
  constructor() {
    super("document lines do not add up to the total");
  }
}

type Data = Record<string, unknown>;

/**
 * Refuses every row of a document whose lines do not add up to the file's
 * total. `written` gives the header and lines that will be saved for the rows
 * of one idempotency key: the check reads exactly what the import writes.
 * Documents in `saved` (already in the books, complete) are left alone, so
 * importing an old file again is not an error.
 */
export function blockWrongTotals(
  rows: Row[],
  fileRows: Record<string, string>[],
  saved: ReadonlySet<string>,
  written: (rows: Data[]) => { header: Data; lines: TotalLine[] } | undefined,
  differsText: (fileTotal: string, linesTotal: string) => string,
): Row[] {
  const docs = new Map<string, Data[]>();
  for (const r of rows) {
    if (r.kind === "blocked" || saved.has(r.idempotencyKey)) continue;
    docs.set(r.idempotencyKey, [...(docs.get(r.idempotencyKey) ?? []), r.data]);
  }
  const wrong = new Map<string, string>();
  for (const [key, members] of docs) {
    const doc = written(members);
    if (!doc) continue;
    const { header } = doc;
    const result = documentAmounts(
      doc.lines,
      String(header.total),
      String(header.currencyCode),
    );
    if (!result.matches) {
      wrong.set(
        key,
        differsText(
          new Money(String(header.total)).toFixed(2),
          result.linesTotal,
        ),
      );
    }
  }
  return rows.map((r): Row => {
    const text = r.kind === "blocked" ? undefined : wrong.get(r.idempotencyKey);
    return text === undefined || r.kind === "blocked"
      ? r
      : {
          kind: "blocked",
          rowNumber: r.rowNumber,
          raw: fileRows[r.rowNumber - 2] ?? {},
          messages: [text],
        };
  });
}
