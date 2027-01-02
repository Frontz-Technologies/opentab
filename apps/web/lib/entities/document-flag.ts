import { z } from "zod";

const signedAmount = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

/**
 * What the myDATA values dialog shows; the write applies only if both still
 * match.
 */
export const sourceChangeSchema = z.object({
  expenseTotal: signedAmount,
  expenseVat: signedAmount,
  recordTotal: signedAmount,
  recordVat: signedAmount,
});

/** The payments a "Same document" confirmation named; absent when it asked nothing. */
export const confirmedPaymentsSchema = z
  .object({ staysId: z.uuid(), goesId: z.uuid() })
  .optional();

/** A real calendar date in a range the database stores and the app can show. */
const validDate = z
  .string()
  .date()
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    return year >= 1900 && year <= 2100;
  })
  .optional()
  .catch(undefined);

/**
 * Query string of `/inbox`. Every field falls back to its default when the
 * value is missing or invalid, so a hand-edited URL never errors.
 */
export const inboxFilterSchema = z
  .object({
    from: validDate,
    to: validDate,
    page: z.coerce.number().int().positive().catch(1),
  })
  // A reversed range would match nothing, so the two dates trade places.
  .transform((f) =>
    f.from && f.to && f.from > f.to ? { ...f, from: f.to, to: f.from } : f,
  );
