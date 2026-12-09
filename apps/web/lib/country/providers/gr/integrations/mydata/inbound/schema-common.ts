import { z } from "zod";
import { parseXsdAmount } from "./xsd-numbers";

/**
 * AADE `AmountType`, read as the official schema defines it (see
 * `xsd-numbers.ts`). A failure carries only a reason code in its message,
 * never the value. Starts from `z.unknown()` so an absent element gets the
 * `missing` reason instead of a type error. Add `.optional()` where the element may be absent.
 */
export const amountString = z.unknown().transform((value, ctx) => {
  const result = parseXsdAmount(value);
  if (result.ok) return result.value;
  ctx.addIssue({ code: "custom", message: result.reason });
  return z.NEVER;
});

/** Quantities and exchange rates: decimal, kept as the exact text. */
export const decimalString = z.string().regex(/^\d{1,15}(\.\d{1,8})?$/);

/** Small integers such as line numbers and VAT categories, kept as text. */
export const intString = z.string().regex(/^\d{1,9}$/);

const MAX_MARK = "9223372036854775807";

/**
 * True when a digit string of 1 to 19 digits fits `xs:long`. Compares text, so
 * it is safe on any input: Zod still runs a refine after the regex failed.
 */
function fitsLong(v: string): boolean {
  if (v.length < MAX_MARK.length) return true;
  return v.length === MAX_MARK.length && v <= MAX_MARK;
}

/** `xs:long` MARK. Kept as text: values above 2^53 are not exact as numbers. */
export const markString = z
  .string()
  .regex(/^\d{1,19}$/)
  .refine(fitsLong);

/** `xs:date`, optionally with a zone suffix. Output is `YYYY-MM-DD`. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(Z|[+-]\d{2}:\d{2})?$/)
  .transform((v) => v.slice(0, 10))
  .refine((v) => {
    const [y, m, d] = v.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return (
      date.getUTCFullYear() === y &&
      date.getUTCMonth() === m - 1 &&
      date.getUTCDate() === d
    );
  });

/** Document type such as `2.1` or `11.4`. Not a closed list, so new types pass. */
export const invoiceTypeString = z.string().regex(/^\d{1,2}(\.\d{1,2})?$/);

/** True for the text of an empty container element. */
export function isBlank(value: unknown): boolean {
  return typeof value === "string" && value.trim() === "";
}

/** Normalises a single child, an array, or an empty element to an array. */
export function toArray(value: unknown): unknown[] {
  if (value === undefined || isBlank(value)) return [];
  return Array.isArray(value) ? value : [value];
}

/** A list where the XML may hold one child, many, or none. */
export function many<T extends z.ZodType>(schema: T) {
  return z.preprocess(toArray, z.array(schema));
}
