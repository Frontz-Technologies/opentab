import type { LineItem } from "@/components/invoicing/line-items-builder";
import { statedOverflow } from "@/lib/entities/bill-form";
import type { BillFormValues } from "@/lib/entities";
import type { CurrentFormState } from "@/lib/expenses/extraction-preview-state";

type FormLine = BillFormValues["lines"][number];

/** What a stored line carries that no control of the form edits. */
type LineExtra = Pick<
  FormLine,
  | "productId"
  | "unitCode"
  | "exemptionReasonCode"
  | "exemptionReasonText"
  | "otherTaxes"
  | "vatBase"
> & {
  /** The stored line has a VAT row. */
  hasVat?: boolean;
};

/** The amounts of one line of a recorded bill, as the person reads them off the paper. */
export interface StatedAmounts {
  netAmount: string;
  /** "" on a line without VAT. */
  vatAmount: string;
}

/** Everything the person can change. */
export interface BillFields extends CurrentFormState {
  exchangeRate: string;
  internalNotes: string;
  /** "" while the form says nothing about a payment; never filled by the form. */
  paidOn: string;
  /** Recorded bills: the total on the paper, to check the amounts against. */
  totalAsPrinted: string;
  /** Recorded bills: by line id. */
  amounts: Record<string, StatedAmounts>;
}

/** What the bill brought with it and the form sends back. */
export interface BillStored {
  recorded: boolean;
  extras: Record<string, LineExtra>;
  documentTaxes?: BillFormValues["documentTaxes"];
}

export const emptyFields = (
  currencyCode: string,
  today: string,
): BillFields => ({
  contactId: "",
  supplierName: "",
  supplierVat: "",
  supplierInvoiceNumber: "",
  expenseDate: today,
  currencyCode,
  description: "",
  categoryId: "",
  items: [],
  usesInclusiveTax: false,
  exchangeRate: "",
  internalNotes: "",
  paidOn: "",
  totalAsPrinted: "",
  amounts: {},
});

function lineOf(
  item: LineItem,
  fields: BillFields,
  stored: BillStored,
): FormLine {
  const { hasVat: _, ...extra } = stored.extras[item.id] ?? {};
  const stated = stored.recorded ? fields.amounts[item.id] : undefined;
  return {
    ...extra,
    name: item.name,
    description: item.description || null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    unitCode: item.unitCode || null,
    categoryCode: item.categoryCode,
    taxRate: item.taxRate,
    ...(stated && {
      netAmount: stated.netAmount || undefined,
      vatAmount: stated.vatAmount || undefined,
    }),
  };
}

/** The values of one save, or of the form as it was opened. */
export function toValues(
  fields: BillFields,
  stored: BillStored,
  attempt: { attemptId: string; fileId?: string },
  baseCurrency: string,
): BillFormValues {
  return {
    contactId: fields.contactId || null,
    supplierName: fields.supplierName,
    supplierTaxId: fields.supplierVat,
    number: fields.supplierInvoiceNumber,
    issueDate: fields.expenseDate,
    currencyCode: fields.currencyCode,
    ...(fields.currencyCode !== baseCurrency &&
      fields.exchangeRate && { exchangeRate: fields.exchangeRate }),
    pricesIncludeTax: fields.usesInclusiveTax,
    categoryId: fields.categoryId || null,
    notes: fields.description,
    internalNotes: fields.internalNotes,
    paidOn: fields.paidOn || null,
    attemptId: attempt.attemptId,
    ...(attempt.fileId && { fileId: attempt.fileId }),
    ...(stored.recorded && { amountsMode: "recorded" as const }),
    ...(stored.documentTaxes && { documentTaxes: stored.documentTaxes }),
    ...(fields.totalAsPrinted && { totalAsPrinted: fields.totalAsPrinted }),
    lines: fields.items.map((item) => lineOf(item, fields, stored)),
  };
}

/**
 * Whether a form is still the one the user chose to save as a new expense: the
 * same, or the same with lines whose rate was blank then and is filled now.
 * Only with prices that include VAT, where a rate does not change the total;
 * before VAT the total is known only with the rate, so it is checked again.
 */
export function isChosenForm(chosen: BillFields, now: BillFields): boolean {
  const blanked =
    chosen.usesInclusiveTax && now.items.length === chosen.items.length
      ? now.items.map((item, i) =>
          chosen.items[i].taxRate.trim() === ""
            ? { ...item, taxRate: "" }
            : item,
        )
      : now.items;
  return (
    identityOfFields(chosen) === identityOfFields({ ...now, items: blanked })
  );
}

/** What identifies the document, without line ids, which a new fill makes afresh. */
export const identityOfFields = (s: BillFields) =>
  JSON.stringify([
    s.contactId,
    s.supplierName,
    s.supplierVat,
    s.supplierInvoiceNumber,
    s.expenseDate,
    s.currencyCode,
    s.usesInclusiveTax,
    s.items.map(({ name, quantity, unitPrice, taxRate }) => [
      name,
      quantity,
      unitPrice,
      taxRate,
    ]),
  ]);

const MONEY = /^\d{1,12}(\.\d{1,4})?$/;

/** Marks the line, or the total, whose typed amounts are over the limit. */
function addOverflow(fields: BillFields, wrong: Set<string>) {
  const over = statedOverflow(
    fields.items.map((i) => fields.amounts[i.id] ?? {}),
  );
  for (const row of over?.lines ?? []) {
    wrong.add(`${fields.items[row].id}.amount`);
  }
  if (over?.total) wrong.add("total");
}

/** The wrong fields of a recorded bill's lines, as `<line id>.<field>`. */
export function recordedErrors(
  fields: BillFields,
  stored: BillStored,
): Set<string> {
  const wrong = new Set<string>();
  for (const item of fields.items) {
    const stated = fields.amounts[item.id];
    const checks = {
      name: item.name.trim() !== "",
      quantity:
        /^\d{1,8}(\.\d{1,4})?$/.test(item.quantity) &&
        Number(item.quantity) > 0,
      unitPrice: /^\d{1,10}(\.\d{1,6})?$/.test(item.unitPrice),
      // VAT above 0 needs a rate above 0.
      taxRate:
        /^(100(\.0{1,4})?|\d{1,2}(\.\d{1,4})?)$/.test(item.taxRate) &&
        (Number(item.taxRate) > 0 || !(Number(stated?.vatAmount) > 0)),
      netAmount: MONEY.test(stated?.netAmount ?? ""),
      // A line with a VAT row keeps one: 0 is typed, never left empty.
      vatAmount: stored.extras[item.id]?.hasVat
        ? MONEY.test(stated?.vatAmount ?? "")
        : !stated?.vatAmount || MONEY.test(stated.vatAmount),
    };
    for (const [name, ok] of Object.entries(checks)) {
      if (!ok) wrong.add(`${item.id}.${name}`);
    }
  }
  if (fields.totalAsPrinted && !MONEY.test(fields.totalAsPrinted)) {
    wrong.add("totalAsPrinted");
  }
  addOverflow(fields, wrong);
  return wrong;
}
