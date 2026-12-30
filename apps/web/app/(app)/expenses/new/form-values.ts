import type { LineItem } from "@/components/invoicing/line-items-builder";
import type { BillFormValues } from "@/lib/entities";
import type { CurrentFormState } from "@/lib/expenses/extraction-preview-state";
import { billFormAmounts } from "@/lib/invoicing/bill-form-input";
import type { BillDetail } from "../[id]/bill-load";

type FormLine = BillFormValues["lines"][number];

/** What a stored line carries that no control of the form edits. */
export type LineExtra = Pick<
  FormLine,
  | "productId"
  | "unitCode"
  | "exemptionReasonCode"
  | "exemptionReasonText"
  | "storedVat"
  | "otherTaxes"
  | "vatBase"
>;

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

const plainRate = (rate: string) => rate.replace(/(\.\d*?)0+$|\.$/, "$1");

/** The fields of a stored bill or supplier credit, as `get` answers it. */
export function fieldsOfBill(
  bill: BillDetail,
  baseCurrency: string,
): { fields: BillFields; stored: BillStored } {
  const amounts = billFormAmounts(bill.lines, bill.amountsMode);
  const recorded = amounts.amountsMode === "recorded";
  const extras: BillStored["extras"] = {};
  const stated: BillFields["amounts"] = {};
  const items = amounts.lines.map((line, i): LineItem => {
    const id = bill.lines[i].id;
    extras[id] = {
      productId: line.productId,
      unitCode: line.unitCode,
      exemptionReasonCode: line.exemptionReasonCode,
      exemptionReasonText: line.exemptionReasonText,
      storedVat: line.storedVat,
      otherTaxes: line.otherTaxes,
      vatBase: line.vatBase,
    };
    if (recorded) {
      stated[id] = {
        netAmount: line.netAmount ?? "",
        vatAmount: line.vatAmount ?? "",
      };
    }
    const vat = bill.lines[i].taxes.find((t) => t.taxType === "vat");
    return {
      id,
      productId: line.productId ?? "",
      sortOrder: i,
      name: line.name,
      description: line.description ?? "",
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      unit: "",
      taxCategory: line.taxCategory,
      taxRate: line.taxRate,
      // Shown as stored until the person changes the line.
      taxAmount: vat?.amount ?? "0.00",
      lineTotal: bill.lines[i].netAmount,
    };
  });
  return {
    fields: {
      ...emptyFields(bill.currencyCode, bill.issueDate),
      contactId: bill.contactId ?? "",
      supplierName: bill.counterpartyName ?? "",
      supplierVat: bill.counterpartyTaxId ?? "",
      supplierInvoiceNumber: bill.number ?? "",
      description: bill.notes ?? "",
      internalNotes: bill.internalNotes ?? "",
      categoryId: bill.categoryId ?? "",
      usesInclusiveTax: bill.pricesIncludeTax,
      exchangeRate:
        bill.currencyCode === baseCurrency ? "" : plainRate(bill.exchangeRate),
      // The stored payment is a fact the person may move or take back.
      paidOn: bill.paidOn ?? "",
      items,
      amounts: stated,
    },
    stored: {
      recorded,
      extras,
      documentTaxes: amounts.documentTaxes,
    },
  };
}

/** A new form that starts from an earlier expense: who and how, no date, number, lines or payment. */
export function fieldsLike(bill: BillDetail, base: BillFields): BillFields {
  return {
    ...base,
    contactId: bill.contactId ?? "",
    supplierName: bill.counterpartyName ?? "",
    supplierVat: bill.counterpartyTaxId ?? "",
    categoryId: bill.categoryId ?? "",
    currencyCode: bill.currencyCode,
    usesInclusiveTax: bill.pricesIncludeTax,
    description: bill.notes ?? "",
    internalNotes: bill.internalNotes ?? "",
  };
}

function lineOf(
  item: LineItem,
  fields: BillFields,
  stored: BillStored,
): FormLine {
  const extra = stored.extras[item.id];
  const stated = stored.recorded ? fields.amounts[item.id] : undefined;
  return {
    ...extra,
    name: item.name,
    description: item.description || null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    unit: item.unit || null,
    taxCategory: (item.taxCategory || "standard") as FormLine["taxCategory"],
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
