import { and, eq } from "drizzle-orm";
import { invoices } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createLogger } from "@/lib/logging";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-submit");

/**
 * A cancellation goes to the tax authority. An invoice received from another
 * system was never issued by this org, so this org cannot cancel it. Returns
 * the refusal for an external invoice of the org, and null for anything else.
 */
export async function refuseExternalCancel(
  invoiceId: string,
  orgId: string,
): Promise<SubmitInvoiceResult[] | null> {
  const [target] = await db
    .select({ origin: invoices.origin })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.orgId, orgId)));
  if (target?.origin !== "external") return null;
  log.warn("cancel: refusing external invoice", { invoiceId, orgId });
  return [
    {
      kind: "unknown",
      ok: false,
      errorCode: "EXTERNAL_INVOICE",
      error: "External invoices cannot be cancelled",
    },
  ];
}
