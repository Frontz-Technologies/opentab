"use server";

import { revalidatePath } from "next/cache";
import { authorize, FORBIDDEN, authorizeSession } from "@/lib/permissions";
import {
  submitInvoiceThroughPlugins,
  cancelInvoiceOnPlugins,
} from "@/lib/country/submit-invoice";

export async function retryIntegrationSubmission(invoiceId: string) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const results = await submitInvoiceThroughPlugins(invoiceId, {
    id: session.org.id,
    taxId: session.org.taxId,
    countryCode: session.org.countryCode,
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);

  const firstFail = results.find((r) => !r.ok);
  if (firstFail) {
    return {
      success: false,
      error: firstFail.error,
      errorCode: firstFail.errorCode,
    };
  }
  return { success: true };
}

export async function cancelIntegrationSubmission(invoiceId: string) {
  const session = await authorizeSession("books.write");
  if (!session) return { success: false as const, error: FORBIDDEN };

  const results = await cancelInvoiceOnPlugins(invoiceId, {
    id: session.org.id,
    taxId: session.org.taxId,
    countryCode: session.org.countryCode,
  });

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);

  const firstFail = results.find((r) => !r.ok);
  if (firstFail) {
    return {
      success: false,
      error: firstFail.error,
      errorCode: firstFail.errorCode,
    };
  }
  return { success: true };
}
