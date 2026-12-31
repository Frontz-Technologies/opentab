import { z } from "zod";
import { documentTaxSchema, MAX_LINE_TAXES } from "./document";
import { savedFiguresOf, saleFormLineSchema } from "./sale-form";
import {
  AMOUNT_TOO_LARGE_MESSAGE,
  amountOverflowOf,
  overflowOfSaved,
  type AmountOverflow,
} from "./document-amounts";
import { billLineSchema } from "./document-line";

const money = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);

/** An amount as the columns hold it. */
const storedAmount = z.string().regex(/^-?\d{1,13}(\.\d{1,2})?$/);

/** A tax row of the stored bill that the form does not edit: it goes back as it came. */
const keptTaxSchema = documentTaxSchema.extend({
  amount: storedAmount.optional(),
  baseAmount: storedAmount.optional(),
});
const keptTaxes = z.array(keptTaxSchema).max(MAX_LINE_TAXES);

export const billFormLineSchema = saleFormLineSchema.extend({
  /** Recorded bills only: the amounts as the document states them. */
  netAmount: money.optional(),
  /** Absent: the line has no VAT row. */
  vatAmount: money.optional(),
  /** Only when the VAT is not on the whole net. */
  vatBase: money.optional(),
  otherTaxes: keptTaxes.optional(),
  /** The VAT row of the stored line, sent back while its VAT is untouched; null: it had none. */
  storedVat: keptTaxSchema
    .omit({ taxType: true, amount: true, baseAmount: true })
    .nullable()
    .optional(),
});

/** What the form of a supplier bill holds. Who must be named and what may change is the server's to say. */
const fields = z.strictObject({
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
  /** `recorded`: the amounts are typed as printed, never computed. Absent: computed. */
  amountsMode: z.enum(["computed", "recorded"]).optional(),
  /** Taxes on the whole of a computed bill, such as tax withheld. */
  documentTaxes: keptTaxes.optional(),
  /** The total on the paper, to check the typed amounts against. */
  totalAsPrinted: money.optional(),
  lines: z.array(billFormLineSchema).min(1).max(1000),
});

/** Typed amounts as they would be stored: a line is its net and its VAT. */
export function statedOverflow(
  lines: { netAmount?: string; vatAmount?: string }[],
): AmountOverflow | null {
  const saved = lines.map((l) => {
    const tax = Number(l.vatAmount) || 0;
    const total = (Number(l.netAmount) || 0) + tax;
    return { taxAmount: String(tax), lineTotal: total.toFixed(2) };
  });
  return overflowOfSaved(saved, () => {
    const sum = (of: "taxAmount" | "lineTotal") =>
      saved.reduce((all, l) => all + Number(l[of]), 0).toFixed(2);
    return {
      subtotal: "0",
      taxAmount: sum("taxAmount"),
      total: sum("lineTotal"),
    };
  });
}

/** Which amounts of a bill are over the limit of the sales form. */
function billOverflow(form: z.infer<typeof fields>): AmountOverflow | null {
  if (form.amountsMode === "recorded") return statedOverflow(form.lines);
  return amountOverflowOf(
    form.lines.map((l, sortOrder) => ({ ...l, sortOrder, description: "" })),
    form.pricesIncludeTax,
    savedFiguresOf(form.currencyCode),
    billLineSchema,
  );
}

function refuseOverflow(form: z.infer<typeof fields>, ctx: z.RefinementCtx) {
  const over = billOverflow(form);
  const refuse = (path: (string | number)[]) =>
    ctx.addIssue({ code: "custom", message: AMOUNT_TOO_LARGE_MESSAGE, path });
  for (const row of over?.lines ?? []) refuse(["lines", row, "lineTotal"]);
  if (over?.total) refuse(["total"]);
}

export const billFormSchema = fields.superRefine((form, ctx) => {
  refuseOverflow(form, ctx);
  if (form.amountsMode !== "recorded") return;
  const refuse = (i: number, field: string) =>
    ctx.addIssue({
      code: "custom",
      path: ["lines", i, field],
      message: "recorded_amounts",
    });
  form.lines.forEach((line, i) => {
    if (line.netAmount === undefined) refuse(i, "netAmount");
    // VAT needs its rate: without one it would be dropped, or booked at 0%.
    if (Number(line.vatAmount ?? 0) > 0 && Number(line.taxRate) === 0) {
      refuse(i, "taxRate");
    }
  });
});

export type BillFormValues = z.infer<typeof billFormSchema>;

/** What the check for an expense the user already has compares; client input. */
export const billCheckSchema = z.object({
  kind: z.enum(["bill", "supplier_credit"]),
  attemptId: z.uuid(),
  contactId: z.uuid().nullable(),
  supplierName: z.string().max(255),
  supplierTaxId: z.string().max(50),
  number: z.string().max(100),
  /** A date that is no real day counts as not read, so the rest still runs. */
  issueDate: z.string().max(10).pipe(z.iso.date().catch("")),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  pricesIncludeTax: z.boolean(),
  /** Differences whose value the receipt gave, so the panel can say so. */
  receiptFields: z
    .array(z.enum(["number", "date", "currency", "party", "amount", "vat"]))
    .max(6),
  lines: z
    .array(
      z.object({
        quantity: z.string().max(20),
        unitPrice: z.string().max(20),
        taxRate: z.string().max(10),
      }),
    )
    .max(1000),
});

export type BillCheckValues = z.infer<typeof billCheckSchema>;
