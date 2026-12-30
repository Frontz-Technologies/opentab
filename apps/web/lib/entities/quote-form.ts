import { z } from "zod";
import { saleFormSchema } from "./sale-form";

/** The new quote form: the sale form with a last day of validity in place of the due date. */
export const quoteFormSchema = saleFormSchema
  .omit({ dueDate: true })
  .extend({ validUntil: z.iso.date() });

export type QuoteFormValues = z.infer<typeof quoteFormSchema>;
