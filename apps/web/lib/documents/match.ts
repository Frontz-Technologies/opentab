import { and, eq, isNotNull } from "drizzle-orm";
import { countryIntegrationSubmissions } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

export type MatchTarget =
  | { type: "expense"; id: string; document?: true }
  | { type: "invoice"; id: string }
  | { type: "credit_note"; id: string };

/** The invoice OpenTab sent under this MARK, if any. */
export async function findSubmittedInvoice(
  db: Db,
  orgId: string,
  mark: string | null,
): Promise<string | null> {
  const [submission] = await db
    .select({ invoiceId: countryIntegrationSubmissions.invoiceId })
    .from(countryIntegrationSubmissions)
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        eq(countryIntegrationSubmissions.externalId, mark ?? ""),
        isNotNull(countryIntegrationSubmissions.invoiceId),
      ),
    )
    .limit(1);
  return submission?.invoiceId ?? null;
}
