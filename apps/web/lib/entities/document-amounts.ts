import type { z } from "zod";
import { lineSchema, lineErrorsOf, type LineField } from "./document-line";
import {
  calculateInvoiceTotals,
  calculateLineTotal,
} from "@/lib/invoicing/calculations";

/** The reason code of a document or line whose stored amount does not fit. */
export const AMOUNT_TOO_LARGE_MESSAGE = "amount_too_large";

/** The most a money column (12,2) holds. */
const MOST_STORED = 9999999999.99;

const tooLarge = (...amounts: string[]) =>
  amounts.some((a) => Math.abs(Number(a)) > MOST_STORED);

export interface AmountOverflow {
  /** Rows whose own tax or total does not fit. */
  lines: number[];
  /** True when every row fits and the sum of them does not. */
  total: boolean;
}

interface Saved {
  taxAmount: string;
  lineTotal: string;
}
interface SavedTotals {
  subtotal: string;
  taxAmount: string;
  total: string;
}

/**
 * Which of the amounts a save would store do not fit: the rows whose tax or
 * total is too large, else the document's subtotal, tax or total. For a caller
 * that works the amounts out itself (a draft with its own tax amounts).
 */
export function overflowOfSaved(
  lines: Saved[],
  totals: () => SavedTotals,
): AmountOverflow | null {
  const rows = lines.flatMap((l, i) =>
    tooLarge(l.taxAmount, l.lineTotal) ? [i] : [],
  );
  if (rows.length) return { lines: rows, total: false };
  const sum = totals();
  return tooLarge(sum.subtotal, sum.taxAmount, sum.total)
    ? { lines: [], total: true }
    : null;
}

/** The amounts a save would store: each line's, then the document's. */
export type SavedFigures = (
  lines: Array<z.output<typeof lineSchema>>,
  usesInclusiveTax: boolean,
) => { lines: Saved[]; totals: SavedTotals };

const invoiceFigures: SavedFigures = (lines, usesInclusiveTax) => ({
  lines: lines.map((l) => calculateLineTotal({ ...l, usesInclusiveTax })),
  totals: calculateInvoiceTotals(lines, usesInclusiveTax),
});

/**
 * Which stored amounts would not fit, worked out with the calculation the save
 * uses (`figures`: the invoice calculation unless the caller names its own). Lines `lineSchema` refuses are skipped: they are named by their own
 * check. Null when everything fits.
 */
export function amountOverflowOf(
  items: unknown[],
  usesInclusiveTax: boolean,
  figures: SavedFigures = invoiceFigures,
  /** What reads a line: the caller's own when its prices are finer. */
  line: z.ZodType = lineSchema,
): AmountOverflow | null {
  const valid: Array<z.output<typeof lineSchema> & { row: number }> = [];
  items.forEach((item, row) => {
    const read = line.safeParse(item);
    if (read.success)
      valid.push({ ...(read.data as z.output<typeof lineSchema>), row });
  });
  const saved = figures(valid, usesInclusiveTax);
  const over = overflowOfSaved(saved.lines, () => saved.totals);
  return over && { ...over, lines: over.lines.map((i) => valid[i].row) };
}

/** Puts an overflow on a schema: at the line, or at the total. */
export function addAmountIssues(
  over: AmountOverflow | null,
  ctx: z.RefinementCtx,
) {
  for (const row of over?.lines ?? [])
    ctx.addIssue({
      code: "custom",
      message: AMOUNT_TOO_LARGE_MESSAGE,
      path: ["items", row, "lineTotal"],
    });
  if (over?.total)
    ctx.addIssue({
      code: "custom",
      message: AMOUNT_TOO_LARGE_MESSAGE,
      path: ["total"],
    });
}

/** `schema.superRefine(checkAmounts)`: any document with `items` and a tax mode. */
export function checkAmounts(
  data: { items?: unknown[]; usesInclusiveTax?: boolean },
  ctx: z.RefinementCtx,
) {
  addAmountIssues(
    amountOverflowOf(data.items ?? [], !!data.usesInclusiveTax),
    ctx,
  );
}

export interface LineFormErrors {
  rows: Array<LineField[] | undefined>;
  total: boolean;
}

/**
 * What a form shows before it saves: the refused fields of each line, a line
 * whose amount does not fit as `amount`, and the total when only the sum does
 * not fit. Null when the save would take every line.
 */
export function lineFormErrors(
  { items, usesInclusiveTax }: { items: unknown[]; usesInclusiveTax: boolean },
  schema?: z.ZodType,
  figures?: SavedFigures,
): LineFormErrors | null {
  const fields = lineErrorsOf(items, schema) ?? items.map(() => []);
  const over = amountOverflowOf(items, usesInclusiveTax, figures, schema);
  for (const row of over?.lines ?? []) fields[row].push("amount");
  const total = over?.total ?? false;
  if (!total && fields.every((r) => r.length === 0)) return null;
  return { rows: fields.map((r) => (r.length ? r : undefined)), total };
}
