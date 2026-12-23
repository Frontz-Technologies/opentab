"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

export async function createProduct(formData: FormData) {
  return runAction("create_product", formDataToObject(formData));
}

export async function updateProduct(id: string, formData: FormData) {
  return runAction("update_product", { ...formDataToObject(formData), id });
}

export async function deleteProduct(id: string) {
  return runAction("delete_product", { id });
}
