import { z } from "zod";
import type { SALE_CATEGORIES } from "./vat-exemption";
import { MOST_AMOUNT } from "./limits";
import { UNIT_CODES } from "@/lib/books/client";
import { decimalInput, numberInput } from "./number-input";

/**
 * The fields every document line has, and the one strict check of them. A
 * quantity, price or rate that is empty, missing or unreadable is refused: the
 * schema holds no default, so a caller that wants one passes it itself. Zero is
 * a value. Client forms import this file, which must not pull in the db schema.
 */
/** The reason code of a refused line name (empty, blank or too long). */
export const NAME_INVALID_MESSAGE = "name_invalid";

/** The most each value of a line may be; a rate at most 100. */
const MOST = {
  quantity: 99999999.9999,
  unitPrice: MOST_AMOUNT,
  taxRate: 100,
};

export const lineSchema = z.object({
  sortOrder: numberInput({ int: true, min: 0 }),
  name: z
    .string()
    .max(255, { error: NAME_INVALID_MESSAGE })
    .refine((s) => s.trim() !== "", { error: NAME_INVALID_MESSAGE }),
  description: z.string().optional().default(""),
  quantity: decimalInput(4, MOST.quantity),
  unitPrice: decimalInput(2, MOST.unitPrice),
  taxRate: decimalInput(2, MOST.taxRate),
});

/** A supplier's line: their price can be finer than a cent. */
export const billLineSchema = lineSchema.extend({
  unitPrice: decimalInput(6, MOST.unitPrice),
});

/** What each unit code means, for every schema a model fills. */
export const UNIT_CODE_HELP =
  "UN/ECE unit code: C62 one or piece, HUR hour, DAY day, E48 service, MON month, KGM kilogram, LTR litre, MTR metre, KMT kilometre, MTK square metre.";

/** A sales document line: also the catalogue product and unit. */
export const salesLineSchema = lineSchema.extend({
  productId: z.string().uuid().optional().or(z.literal("")),
  unitCode: z
    .enum(UNIT_CODES)
    .optional()
    .describe(
      `${UNIT_CODE_HELP} Leave out and write the unit in the name if none fits.`,
    ),
});

/** A line as a form holds it: every field as typed. */
export interface LineItem {
  id: string;
  productId: string;
  sortOrder: number;
  name: string;
  description: string;
  quantity: string;
  unitPrice: string;
  /** UN/ECE rec 20; "" is none. */
  unitCode: string;
  /** "" only on a supplier's line without VAT. */
  categoryCode: "" | (typeof SALE_CATEGORIES)[number];
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

/** `amount` is the whole line: its stored total does not fit (`document-amounts`). */
export type LineField =
  "name" | "quantity" | "unitPrice" | "taxRate" | "amount";
const LINE_FIELDS: readonly LineField[] = [
  "name",
  "quantity",
  "unitPrice",
  "taxRate",
  "amount",
];

/**
 * The fields of each line the save would refuse, in field order, or null when
 * every line is fine. Row i is the line at index i.
 */
export function lineErrorsOf(
  items: unknown[],
  schema: z.ZodType = lineSchema,
): LineField[][] | null {
  const result = z.array(schema).safeParse(items);
  if (result.success) return null;
  const rows: LineField[][] = items.map(() => []);
  for (const issue of result.error.issues) {
    const [row, field] = issue.path;
    if (typeof row !== "number" || !rows[row]) continue;
    if (!LINE_FIELDS.includes(field as LineField)) continue;
    if (!rows[row].includes(field as LineField))
      rows[row].push(field as LineField);
  }
  for (const row of rows)
    row.sort((a, b) => LINE_FIELDS.indexOf(a) - LINE_FIELDS.indexOf(b));
  return rows;
}
