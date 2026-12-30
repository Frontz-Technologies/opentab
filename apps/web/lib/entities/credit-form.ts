import { z } from "zod";
import { saleFormSchema } from "./sale-form";

export const creditFormSchema = z.strictObject({
  invoiceId: z.uuid(),
  issueDate: z.iso.date(),
  reason: z.enum(["return", "correction", "discount", "other"]),
  reasonNote: z.string().max(50000).nullable().optional(),
  notes: z.string().max(50000).nullable().optional(),
  /** Made once per open form; saving twice with it gives one document. */
  attemptId: z.uuid(),
  lines: saleFormSchema.shape.lines,
});

export type CreditFormValues = z.infer<typeof creditFormSchema>;
