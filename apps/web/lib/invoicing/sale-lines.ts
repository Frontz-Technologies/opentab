import { unitCodeFor } from "@/lib/books";

export interface FormLine {
  productId?: string | null;
  name: string;
  description?: string | null;
  quantity: string;
  unitPrice: string;
  unit?: string | null;
  taxCategory: string;
  taxRate: string;
  exemptionReasonCode?: string | null;
  exemptionReasonText?: string | null;
  /** Unit code kept as stored (UN/ECE rec 20, e.g. "MON"); wins over `unit`. */
  unitCode?: string | null;
  /** VAT category of the chosen exemption reason: E, G, K or O. */
  exemptionCategoryCode?: string | null;
}

interface SaleLineTax {
  taxType: "vat";
  categoryCode: "S" | "Z" | "E" | "G" | "K" | "O" | "AE";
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

/** Form lines as document lines; a unit without a code stays readable in the name. */
export function toDocumentLines(items: FormLine[]): SaleLine[] {
  return items.map((item) => {
    const unit = item.unit?.trim();
    let unitCode: string | null = null;
    let name = item.name;
    if (item.unitCode) {
      unitCode = item.unitCode;
    } else if (unit) {
      try {
        unitCode = unitCodeFor(unit);
      } catch {
        const suffix = ` (${unit})`;
        name = `${[...name].slice(0, 255 - suffix.length).join("")}${suffix}`;
      }
    }
    return {
      productId: item.productId || null,
      name,
      description: item.description || null,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      unitCode,
      taxes: [vatOf(item)],
    };
  });
}

function vatOf(item: FormLine): SaleLineTax {
  const vat = { taxType: "vat", rate: item.taxRate } as const;
  if (Number(item.taxRate) > 0) return { ...vat, categoryCode: "S" };
  if (item.taxCategory === "reverse_charge") {
    return {
      ...vat,
      categoryCode: "AE",
      exemptionReasonCode: "VATEX-EU-AE",
    };
  }
  if (item.taxCategory !== "exempt") return { ...vat, categoryCode: "Z" };
  const {
    exemptionReasonCode: code,
    exemptionReasonText: text,
    exemptionCategoryCode,
  } = item;
  const categories = ["E", "G", "K", "O"] as const;
  const categoryCode =
    categories.find((c) => c === exemptionCategoryCode) ?? "E";
  return {
    ...vat,
    rate: categoryCode === "O" ? null : vat.rate,
    categoryCode,
    ...(code && { exemptionReasonCode: code }),
    ...(text && { exemptionReasonText: text }),
  };
}
