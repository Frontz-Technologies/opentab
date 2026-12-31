import { Money, unitWord } from "@/lib/books/client";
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
    unit: string;
    taxCategory: string;
    taxRate: string;
    taxAmount: string;
    lineTotal: string;
  }[];
  exemptions: Record<
    string,
    { reason: VatExemptionId | "own" | ""; text: string }
  >;
  units: Record<string, { word: string; code: string }>;
};

const VAT: Record<string, { taxCategory: string; rate: string }> = {
  S: { taxCategory: "standard", rate: "" },
  Z: { taxCategory: "zero_rated", rate: "0" },
  AE: { taxCategory: "reverse_charge", rate: "0" },
  E: { taxCategory: "exempt", rate: "0" },
  G: { taxCategory: "exempt", rate: "0" },
  K: { taxCategory: "exempt", rate: "0" },
  O: { taxCategory: "exempt", rate: "0" },
};

const EXEMPT_CATEGORIES = new Set(["AE", "E", "G", "K", "O"]);

type LineVat = CreditLineTax | undefined;
type LineTaxEntry = { taxCategory: string; taxRate: string };
type LineExemption = { reason: VatExemptionId | "own" | ""; text: string };
type StartItem = {
  item: CreditFormStart["items"][number];
  unit: CreditFormStart["units"][string] | null;
  exemption: LineExemption | null;
};

/** The tax category and rate of a line, taken from its VAT row. */
function lineVat(vat: LineVat): LineTaxEntry {
  const category = vat?.categoryCode ?? "";
  const row = VAT[category];
  const taxRate =
    category === "S" && vat?.rate != null
      ? new Money(vat.rate).toFixed()
      : (row?.rate ?? "");
  return { taxCategory: row?.taxCategory ?? "standard", taxRate };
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
  const { taxCategory, taxRate } = lineVat(vat);
  return {
    item: {
      id: line.id,
      productId: line.productId ?? "",
      sortOrder: index,
      name: line.name,
      description: line.description ?? "",
      quantity: new Money(line.quantity).toFixed(),
      unitPrice: new Money(line.unitPrice).toFixed(),
      unit: unitWord(line.unitCode) ?? "",
      taxCategory,
      taxRate,
      taxAmount: "0",
      lineTotal: "0",
    },
    unit:
      line.unitCode !== null
        ? { word: unitWord(line.unitCode) ?? "", code: line.unitCode }
        : null,
    exemption: lineExemption(vat),
  };
}

/** The form starts as a copy of the invoice lines. */
export function creditFormStart(invoice: {
  lines: CreditInvoiceLine[];
}): CreditFormStart {
  const items: CreditFormStart["items"] = [];
  const exemptions: CreditFormStart["exemptions"] = {};
  const units: CreditFormStart["units"] = {};
  invoice.lines.forEach((line, index) => {
    const vat = line.taxes.find((tax) => tax.taxType === "vat");
    const { item, unit, exemption } = startItem(line, index, vat);
    items.push(item);
    if (unit !== null) units[line.id] = unit;
    if (exemption !== null) exemptions[line.id] = exemption;
  });
  return { items, exemptions, units };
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
