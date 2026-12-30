import { z } from "zod";
import { saleFormLineSchema } from "./sale-form";

/** What the form of a supplier bill holds. Who must be named and what may change is the server's to say. */
export const billFormSchema = z.strictObject({
  contactId: z.uuid().nullable(),
  /** The supplier when there is no contact. */
  supplierName: z.string().max(255),
  supplierTaxId: z.string().max(50),
  /** The supplier's own number. */
  number: z.string().max(100),
  issueDate: z.iso.date(),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  exchangeRate: z
    .string()
    .regex(/^(?!0+(\.0+)?$)\d{1,10}(\.\d{1,8})?$/)
    .optional(),
  pricesIncludeTax: z.boolean(),
  categoryId: z.uuid().nullable(),
  /** Printed on the document. */
  notes: z.string().max(50000),
  internalNotes: z.string().max(50000),
  paidOn: z.iso.date().nullable(),
  /** The receipt, uploaded before the save. */
  fileId: z.uuid().optional(),
  /** Made once per open form; saving twice with it gives one bill. */
  attemptId: z.uuid(),
  lines: z.array(saleFormLineSchema).min(1).max(1000),
});

export type BillFormValues = z.infer<typeof billFormSchema>;
