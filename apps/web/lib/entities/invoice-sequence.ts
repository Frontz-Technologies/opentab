import { z } from "zod";
import { invoiceSequences } from "@opentab/db/schema";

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

export const updateInvoiceNumberingSchema = z.object({
  prefix: z.string().min(1).max(20),
  digitCount: z.coerce.number().int().min(3).max(10),
  includeYear: z.coerce.boolean(),
  pattern: z
    .string()
    .optional()
    .transform((s) => (s && s.length > 0 ? s : null))
    .pipe(numberingPatternSchema.nullable()),
});
