import { plainVatCategory } from "@/lib/entities";
import { soleExemptionOf, vatExemptionByCode } from "@/lib/books/client";

export interface FormLine {
  productId?: string | null;
  name: string;
  description?: string | null;
  quantity: string;
  unitPrice: string;
  /** UN/ECE rec 20, e.g. "HUR"; blank is none. */
  unitCode?: string | null;
  /** UNCL5305; "" is a line with no VAT row. */
  categoryCode: string;
  taxRate: string;
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
}

interface SaleLineTax {
  taxType: "vat";
  categoryCode: string;
  rate: string | null;
  exemptionReasonCode?: string;
  exemptionReasonText?: string;
}

export interface SaleLine {
  productId: string | null;
  name: string;
  description: string | null;
  quantity: string;
  unitPrice: string;
  unitCode: string | null;
  taxes: SaleLineTax[];
}

/** A supplier's line ("bill") gets no reason code it did not come with. */
export function toDocumentLines(
  items: FormLine[],
  side: "sale" | "bill" = "sale",
): SaleLine[] {
  return items.map((item) => ({
    productId: item.productId || null,
    name: item.name,
    description: item.description || null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    unitCode: item.unitCode || null,
    taxes: taxesOf(item, side),
  }));
}

/** A rate above 0 is standard (L and M stay); at 0 the category and its reason say why. */
function taxesOf(item: FormLine, side: "sale" | "bill"): SaleLineTax[] {
  const { categoryCode, taxRate: rate } = item;
  const plain = plainVatCategory(rate);
  if (categoryCode === "" && plain === "Z") return [];
  const vat = { taxType: "vat", rate } as const;
  if (categoryCode === "L" || categoryCode === "M")
    return [{ ...vat, categoryCode }];
  if (plain === "S" || categoryCode === "S" || categoryCode === "Z")
    return [{ ...vat, categoryCode: plain }];
  const only = side === "sale" ? soleExemptionOf(categoryCode) : undefined;
  const code = item.exemptionReasonCode ?? only?.code ?? null;
  const text = item.exemptionReasonText;
  const category = vatExemptionByCode(code)?.categoryCode ?? categoryCode;
  return [
    {
      ...vat,
      rate: category === "O" ? null : rate,
      categoryCode: category,
      ...(code && { exemptionReasonCode: code }),
      ...(text && { exemptionReasonText: text }),
    },
  ];
}
