import { and, eq } from "drizzle-orm";
import { documents, invoices } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import type { SubmitInvoiceResult } from "./submit-invoice";

const log = createLogger("country-submit");

/**
 * Another system issued the invoice, so this org cannot cancel it. Returns the
 * refusal for an external invoice or document of the org, null otherwise.
 */
export async function refuseExternalCancel(
  db: Db,
  target: { invoiceId: string } | { documentId: string },
  orgId: string,
): Promise<SubmitInvoiceResult[] | null> {
  const external =
    "documentId" in target
      ? (
          await db
            .select({ issuer: documents.issuer })
            .from(documents)
            .where(
              and(
                eq(documents.id, target.documentId),
                eq(documents.orgId, orgId),
              ),
            )
        )[0]?.issuer === "external"
      : (
          await db
            .select({ origin: invoices.origin })
            .from(invoices)
            .where(
              and(eq(invoices.id, target.invoiceId), eq(invoices.orgId, orgId)),
            )
        )[0]?.origin === "external";
  if (!external) return null;
  log.warn("cancel: refusing external invoice", { orgId });
  return [
    {
      kind: "unknown",
      ok: false,
      errorCode: "EXTERNAL_INVOICE",
      error: "External invoices cannot be cancelled",
    },
  ];
}
