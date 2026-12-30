import { Money } from "@/lib/books";
import type { LineItem } from "@/components/invoicing/line-items-builder";
import { billFormAmounts } from "@/lib/invoicing/bill-form-input";
import type { BillDetail } from "../[id]/bill-load";
import { emptyFields, type BillFields, type BillStored } from "./form-values";

/** Reading a stored expense into the form. Server side: the amounts come from lib/invoicing. */
const plainRate = (rate: string) => new Money(rate).toFixed();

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
