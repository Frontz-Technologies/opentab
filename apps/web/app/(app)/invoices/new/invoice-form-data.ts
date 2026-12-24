import type { LineItem } from "@/components/invoicing/line-items-builder";
import { isForbidden } from "@/components/forms/is-forbidden";
import { INVOICE_SAVE_FAILED_CODE, RATE_UNAVAILABLE_CODE } from "@/lib/config";
import { contactSnapshot } from "./contact-snapshot";

type Snapshot = Parameters<typeof contactSnapshot>[0];

interface InvoiceFormFields {
  contactId: string;
  issueDate: string;
  dueDate: string;
  currencyCode: string;
  usesInclusiveTax: boolean;
  contact: Snapshot;
  notes: string;
  terms: string;
  internalNotes: string;
  items: LineItem[];
  publish: boolean;
}

/** The fields `createInvoice` reads, as one form post. */
export function invoiceFormData(fields: InvoiceFormFields) {
  const formData = new FormData();
  formData.set("contactId", fields.contactId);
  formData.set("issueDate", fields.issueDate);
  formData.set("dueDate", fields.dueDate);
  formData.set("currencyCode", fields.currencyCode);
  formData.set("usesInclusiveTax", String(fields.usesInclusiveTax));
  for (const [key, value] of Object.entries(contactSnapshot(fields.contact))) {
    formData.set(key, value);
  }
  formData.set("notes", fields.notes);
  formData.set("terms", fields.terms);
  formData.set("internalNotes", fields.internalNotes);
  formData.set("items", JSON.stringify(fields.items));
  if (fields.publish) formData.set("publish", "true");
  return formData;
}

/** What a `createInvoice` call came to; null is a call that was rejected. */
export function saveOutcome(
  result: { success: boolean; error?: unknown } | null,
): "saved" | "forbidden" | "rate" | "failed" | "other" {
  if (!result) return "failed";
  if (result.success) return "saved";
  if (isForbidden(result)) return "forbidden";
  const codes = (result.error as { _?: string[] } | undefined)?._ ?? [];
  if (codes.includes(RATE_UNAVAILABLE_CODE)) return "rate";
  return codes.includes(INVOICE_SAVE_FAILED_CODE) ? "failed" : "other";
}
