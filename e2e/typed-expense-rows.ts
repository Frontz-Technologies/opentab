import type { Page } from "@playwright/test";
import { seedBills } from "./bills";
import { fillLineItem, pickFirstCategory } from "./helpers";
import { fillVat } from "./sale-form";

export const TYPED = {
  number: "TYP-743-1",
  supplier: "Typed Check Supplier",
  taxId: "999000111",
};

/** Seeds one booked bill of the user's organisation with the number and supplier the spec types again. */
export async function seedBookedExpense(email: string): Promise<void> {
  seedBills({ email }, [
    {
      supplier: TYPED.supplier,
      supplierTaxId: TYPED.taxId,
      number: TYPED.number,
      date: new Date().toISOString().slice(0, 10),
      net: "50.00",
    },
  ]);
}

/** Types the 50.00 expense of `TYPED` with this invoice number into the new expense form. */
export async function typeExpense(
  page: Page,
  number: string,
  taxId: string = TYPED.taxId,
  supplier: string = TYPED.supplier,
) {
  await page.getByPlaceholder("Select or type a supplier").fill(supplier);
  await page.getByPlaceholder("VAT / Tax ID").fill(taxId);
  await pickFirstCategory(page);
  await page
    .getByText("Supplier invoice #")
    .locator("..")
    .locator("input")
    .fill(number);
  await page.getByRole("button", { name: "Add item" }).click();
  await fillLineItem(page, { name: "Office supplies", qty: "1", price: "50" });
  // The seeded bills carry no VAT; the totals must match.
  await fillVat(page, "0");
}

/** Seeds a bill of the same supplier and total as `typeExpense`, with no invoice number. */
export async function seedUnnumberedExpense(email: string): Promise<void> {
  seedBills({ email }, [
    {
      supplier: TYPED.supplier,
      supplierTaxId: TYPED.taxId,
      date: new Date().toISOString().slice(0, 10),
      net: "50.00",
    },
  ]);
}
