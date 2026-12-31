import type { LineItem } from "@/components/invoicing/line-items-builder";
import { quoteFigures } from "@/lib/books/quote-figures";
import { randomUUID } from "@/lib/random-uuid";
import { toAmount } from "@/lib/validation";

interface ExtractedLineItemInput {
  name: string;
  quantity: string;
  unitPrice: string;
  taxRate: string | null;
}

export interface BuildAutofilledLineItemsInput {
  lineItems: readonly ExtractedLineItemInput[];
  totalAmount?: string | null;
  description?: string | null;
  usesInclusiveTax: boolean;
  currency: string;
}

// recalcItem only runs on manual edits, so seeded items must compute taxAmount
// and lineTotal here or the footer totals stay 0.
export function buildAutofilledLineItems(
  input: BuildAutofilledLineItemsInput,
): LineItem[] {
  const { lineItems, totalAmount, description, usesInclusiveTax } = input;

  const toItem = (li: ExtractedLineItemInput, sortOrder: number): LineItem => {
    // A rate the document does not show stays empty: the user picks one, and
    // until then the line carries no VAT.
    const taxRate = li.taxRate?.trim() ?? "";
    const [{ taxAmount, lineTotal }] = quoteFigures(
      [{ quantity: li.quantity, unitPrice: li.unitPrice, taxRate }],
      usesInclusiveTax,
      input.currency,
    ).lines;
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

  // The same reading of the printed total as decidePriceBasis: "45,50" is 45.5,
  // "1,234" is not an amount and gives no line.
  const total = toAmount(totalAmount ?? null);
  if (total) {
    return [
      toItem(
        {
          name: description || "Receipt item",
          quantity: "1",
          unitPrice: Number(total).toFixed(2),
          taxRate: "",
        },
        0,
      ),
    ];
  }

  return [];
}
