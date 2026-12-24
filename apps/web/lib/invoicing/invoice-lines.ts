import { invoiceItems } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { calculateLineTotal } from "./calculations";

export type InvoiceLineInput = {
  productId?: string;
  sortOrder: number;
  name: string;
  description?: string;
  quantity: string;
  unitPrice: string;
  unit?: string;
  taxCategory: string;
  taxRate: string;
};

/** Writes the lines of one invoice with the amounts calculated from the input. */
export async function insertInvoiceLines(
  db: Db,
  invoiceId: string,
  items: InvoiceLineInput[],
  usesInclusiveTax: boolean,
): Promise<void> {
  if (items.length === 0) return;
  await db.insert(invoiceItems).values(
    items.map((item) => {
      const lineTotals = calculateLineTotal({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        usesInclusiveTax,
      });
      return {
        invoiceId,
        productId: item.productId || null,
        sortOrder: item.sortOrder,
        name: item.name,
        description: item.description || null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unit: item.unit || null,
        taxCategory: item.taxCategory,
        taxRate: item.taxRate,
        taxAmount: lineTotals.taxAmount,
        lineTotal: lineTotals.lineTotal,
      };
    }),
  );
}
