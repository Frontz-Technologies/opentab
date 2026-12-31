import { z } from "zod";

/** Input of the flag actions on the documents page. */
export const flagIdSchema = z.object({ flagId: z.string().uuid() });

const signedAmount = z.string().regex(/^-?\d+(\.\d{1,2})?$/);

/**
 * Values shown in the "Use myDATA values" dialog: the expense's total and VAT
 * now, and the record's as they will be written (negative for a credit). The
 * write applies only if they still match.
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

/** Input of "Mark as no VAT". */
export const markNoVatSchema = z.object({ expenseId: z.string().uuid() });

/** Input of "Create expense" and "Ignore" on a source record. */
export const sourceRecordIdSchema = z.object({
  inboundDocumentId: z.string().uuid(),
});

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
 * Query string of `/documents`. Every field falls back to its default when the
 * value is missing or invalid, so a hand-edited URL never errors.
 */
export const documentFilterSchema = z.object({
  tab: z.enum(["all", "todo"]).catch("all"),
  direction: z.enum(["issued", "received"]).optional().catch(undefined),
  from: validDate,
  to: validDate,
  page: z.coerce.number().int().positive().catch(1),
});

export type DocumentFilterInput = z.infer<typeof documentFilterSchema>;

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
