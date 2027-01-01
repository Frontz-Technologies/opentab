"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

export async function createContact(formData: FormData) {
  return runAction("create_contact", formDataToObject(formData));
}

export async function updateContact(id: string, formData: FormData) {
  return runAction("update_contact", { ...formDataToObject(formData), id });
}

export async function deleteContact(id: string) {
  return runAction("delete_contact", { id });
}

export async function lookupVat(vatNumber: string) {
  return runAction("lookup_contact_vat", { vatNumber });
}
