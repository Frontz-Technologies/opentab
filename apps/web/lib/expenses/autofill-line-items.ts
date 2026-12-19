import type { LineItem } from "@/components/invoicing/line-items-builder";
import { calculateLineTotal } from "@/lib/invoicing/calculations";
import { randomUUID } from "@/lib/random-uuid";

export interface ExtractedLineItemInput {
  name: string;
  quantity: string;
  unitPrice: string;
  taxRate: string | null;
}

export interface BuildAutofilledLineItemsInput {
  lineItems: readonly ExtractedLineItemInput[];
  totalAmount?: string | null;
  description?: string | null;
  defaultTaxRate: string;
  usesInclusiveTax: boolean;
}

// recalcItem only runs on manual edits, so seeded items must compute taxAmount
// and lineTotal here or the footer totals stay 0.
export function buildAutofilledLineItems(
  input: BuildAutofilledLineItemsInput,
): LineItem[] {
  const {
    lineItems,
    totalAmount,
    description,
    defaultTaxRate,
    usesInclusiveTax,
  } = input;

  const toItem = (li: ExtractedLineItemInput, sortOrder: number): LineItem => {
    const taxRate = li.taxRate?.trim() || defaultTaxRate;
    const { taxAmount, lineTotal } = calculateLineTotal({
      quantity: li.quantity || "0",
      unitPrice: li.unitPrice || "0",
      taxRate: taxRate || "0",
      usesInclusiveTax,
    });
    return {
      id: randomUUID(),
      productId: "",
      sortOrder,
      name: li.name,
      description: "",
      quantity: li.quantity,
      unitPrice: li.unitPrice,
      unit: "",
      taxCategory: "",
      taxRate,
      taxAmount,
      lineTotal,
    };
  };

  if (lineItems.length > 0) {
    return lineItems.map((li, i) => toItem(li, i));
  }

  if (totalAmount) {
    return [
      toItem(
        {
          name: description || "Receipt item",
          quantity: "1",
          unitPrice: totalAmount,
          taxRate: "",
        },
        0,
      ),
    ];
  }

  return [];
}
