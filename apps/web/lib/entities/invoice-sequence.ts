import { z } from "zod";
import { invoiceSequences } from "@opentab/db/schema";
import { numberInput } from "./number-input";

export { invoiceSequences };
export type { InvoiceSequence, NewInvoiceSequence } from "@opentab/db/schema";

// Placeholders resolved in a pattern string; all other text stays literal.
export const PATTERN_PLACEHOLDERS = [
  "{prefix}",
  "{year}",
  "{month}",
  "{counter}",
  // {counter:N} where N is 1..10 — covered by regex below.
] as const;

// {counter:N} zero-pads the counter to N digits, N in 1..10. The 60-char cap
// keeps the rendered number under invoice_number's 50-char limit.
export const numberingPatternSchema = z
  .string()
  .min(1)
  .max(60)
  .refine(
    (s) => /\{counter(:\d+)?\}/.test(s),
    "Pattern must include a {counter} or {counter:N} placeholder",
  )
  .refine(
    (s) => !/\{counter:(\d+)\}/.test(s) || /\{counter:([1-9]|10)\}/.test(s),
    "Counter padding must be between 1 and 10 digits",
  );

/** A patch: a field left out keeps its value; "" or null clears the pattern. */
export const updateInvoiceNumberingSchema = z.object({
  prefix: z.string().min(1).max(20).optional(),
  digitCount: numberInput({ min: 3, max: 10, int: true }).optional(),
  includeYear: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .optional(),
  pattern: z
    .union([
      z.null(),
      z.literal("").transform(() => null),
      numberingPatternSchema,
    ])
    .optional(),
});
