"use server";

import { formDataToObject } from "@/lib/capabilities";
import { runAction } from "@/lib/web-context";

export async function updateInvoiceNumbering(formData: FormData) {
  return runAction("update_invoice_numbering", formDataToObject(formData));
}

export async function previewInvoiceNumbering(formData: FormData) {
  return runAction("preview_invoice_numbering", formDataToObject(formData));
}
