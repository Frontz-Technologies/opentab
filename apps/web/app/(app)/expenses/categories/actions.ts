"use server";

import { runAction } from "@/lib/capabilities";

export async function deleteCategory(id: string) {
  return runAction("delete_expense_category", { id });
}

export async function setCategoryActive(id: string, active: boolean) {
  return runAction("set_expense_category_active", { id, active });
}
