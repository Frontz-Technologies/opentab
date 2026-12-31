"use server";

import { runAction } from "@/lib/capabilities";

export async function addSupplierContact(input: unknown) {
  return runAction("add_supplier_contact", input);
}
export async function findContactByTaxId(input: unknown) {
  return runAction("find_contact_by_tax_id", input);
}
export async function keepExpenseSupplier(input: unknown) {
  return runAction("keep_expense_supplier", input);
}
