import { Money } from "@/lib/books/client";
import type { CreditFormValues, VatExemptionId } from "@/lib/entities";
import { vatExemptionByCode } from "@/lib/entities";
import { textOrBlank, withExemption } from "./sale-form-input";
import { toDocumentLines } from "./sale-lines";

interface CreditLineTax {
  taxType: string;
  categoryCode: string | null;
  rate: string | null;
  exemptionReasonCode: string | null;
  exemptionReasonText: string | null;
}

interface CreditInvoiceLine {
  id: string;
  name: string;
  description: string | null;
  productId: string | null;
  unitCode: string | null;
  quantity: string;
  unitPrice: string;
  taxes: CreditLineTax[];
}

export type CreditFormStart = {
  items: {
    id: string;
    productId: string;
    sortOrder: number;
    name: string;
    description: string;
    quantity: string;
    unitPrice: string;
    unitCode: string;
    categoryCode: CreditFormValues["lines"][number]["categoryCode"];
    taxRate: string;
    taxAmount: string;
    lineTotal: string;
  }[];
  exemptions: Record<
    string,
    { reason: VatExemptionId | "own" | ""; text: string }
  >;
};

const EXEMPT_CATEGORIES = new Set(["AE", "E", "G", "K", "O"]);

type LineVat = CreditLineTax | undefined;
type LineExemption = { reason: VatExemptionId | "own" | ""; text: string };
type StartItem = {
  item: CreditFormStart["items"][number];
  exemption: LineExemption | null;
};

/** The category and rate of a line, taken from its VAT row. */
function lineVat(vat: LineVat) {
  const categoryCode = (vat?.categoryCode ??
    "S") as CreditFormStart["items"][number]["categoryCode"];
  const taxRate = vat?.rate != null ? new Money(vat.rate).toFixed() : "";
  return {
    categoryCode,
    taxRate: vat && categoryCode !== "S" ? taxRate || "0" : taxRate,
  };
}

/** The exemption entry of a line whose category needs a reason, or null for the others. */
function lineExemption(vat: LineVat): LineExemption | null {
  if (!vat || !EXEMPT_CATEGORIES.has(vat.categoryCode ?? "")) return null;
  return {
    reason:
      vatExemptionByCode(vat.exemptionReasonCode)?.id ??
      (vat.exemptionReasonText ? "own" : ""),
    text: vat.exemptionReasonText ?? "",
  };
}

/** The form item, unit and exemption entry of one invoice line. */
function startItem(
  line: CreditInvoiceLine,
  index: number,
  vat: LineVat,
): StartItem {
  const { categoryCode, taxRate } = lineVat(vat);
  return {
    item: {
      id: line.id,
      productId: line.productId ?? "",
      sortOrder: index,
      name: line.name,
      description: line.description ?? "",
      quantity: new Money(line.quantity).toFixed(),
      unitPrice: new Money(line.unitPrice).toFixed(),
      unitCode: line.unitCode ?? "",
      categoryCode,
      taxRate,
      taxAmount: "0",
      lineTotal: "0",
    },
    exemption: lineExemption(vat),
  };
}

/** The form starts as a copy of the invoice lines. */
export function creditFormStart(invoice: {
  lines: CreditInvoiceLine[];
}): CreditFormStart {
  const items: CreditFormStart["items"] = [];
  const exemptions: CreditFormStart["exemptions"] = {};
  invoice.lines.forEach((line, index) => {
    const vat = line.taxes.find((tax) => tax.taxType === "vat");
    const { item, exemption } = startItem(line, index, vat);
    items.push(item);
    if (exemption !== null) exemptions[line.id] = exemption;
  });
  return { items, exemptions };
}

/** What the server takes from the invoice; without `invoiceId` there is no link to a document. */
export type CreditSource = {
  contactId: string;
  currencyCode: string;
  exchangeRate: string;
  pricesIncludeTax: boolean;
  invoiceId?: string;
};

/** The input of `create_credit_note` for the values of the form; `baseCurrency` is the organisation's own currency. */
export function toCreditInput(
  form: CreditFormValues,
  source: CreditSource,
  baseCurrency: string,
) {
  return {
    contactId: source.contactId,
    currencyCode: source.currencyCode,
    pricesIncludeTax: source.pricesIncludeTax,
    ...(source.currencyCode !== baseCurrency && {
      exchangeRate: source.exchangeRate,
    }),
    ...(source.invoiceId && { credits: [{ documentId: source.invoiceId }] }),
    issueDate: form.issueDate,
    reason: form.reason,
    attemptId: form.attemptId,
    reasonNote: textOrBlank(form.reasonNote),
    notes: textOrBlank(form.notes),
    lines: toDocumentLines(form.lines.map(withExemption)),
  };
}
