import { z } from "zod";

/** Input of the flag actions on the documents page. */
export const flagIdSchema = z.object({ flagId: z.string().uuid() });

/** Input of "Mark as no VAT". */
export const markNoVatSchema = z.object({ expenseId: z.string().uuid() });

/** Input of "Create expense" and "Ignore" on a source record. */
export const sourceRecordIdSchema = z.object({
  inboundDocumentId: z.string().uuid(),
});

const validDate = z.string().date().optional().catch(undefined);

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
