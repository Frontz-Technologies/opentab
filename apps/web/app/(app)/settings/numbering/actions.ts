"use server";

import { formDataToObject, runAction } from "@/lib/capabilities";

export async function updateInvoiceNumbering(formData: FormData) {
  return runAction("update_invoice_numbering", formDataToObject(formData));
}

export async function previewInvoiceNumbering(formData: FormData) {
  return runAction("preview_invoice_numbering", formDataToObject(formData));
}
