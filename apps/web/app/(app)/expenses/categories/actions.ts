"use server";

import { runAction } from "@/lib/capabilities";

export async function deleteCategory(id: string) {
  return runAction("delete_expense_category", { id });
}

export async function toggleCategory(id: string) {
  return runAction("toggle_expense_category", { id });
}
