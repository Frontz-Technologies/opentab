import { and, eq } from "drizzle-orm";
import { documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import type { SubmitInvoiceResult } from "./submit-outcome";

const log = createLogger("country-submit");

/**
 * Another system issued the invoice, so this org cannot cancel it. Returns the
 * refusal for an external document of the org, null otherwise.
 */
export async function refuseExternalCancel(
  db: Db,
  target: { documentId: string },
  orgId: string,
): Promise<SubmitInvoiceResult[] | null> {
  const [doc] = await db
    .select({ issuer: documents.issuer })
    .from(documents)
    .where(
      and(eq(documents.id, target.documentId), eq(documents.orgId, orgId)),
    );
  const external = doc?.issuer === "external";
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
