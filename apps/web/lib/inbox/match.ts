import { and, eq, ne } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

export type MatchTarget =
  | { type: "purchase"; id: string }
  | { type: "invoice"; id: string }
  | { type: "credit_note"; id: string };

/** The invoice or credit note OpenTab sent under this MARK, if any. Scoped to orgId. */
export async function findSubmittedSale(
  db: Db,
  orgId: string,
  mark: string | null,
  kind: "invoice" | "credit_note",
): Promise<string | null> {
  const submissions = countryIntegrationSubmissions;
  const [found] = await db
    .select({ documentId: documents.id })
    .from(submissions)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, submissions.orgId),
        eq(documents.id, submissions.documentId),
      ),
    )
    .where(
      and(
        eq(submissions.orgId, orgId),
        eq(submissions.externalId, mark ?? ""),
        // A MARK stated by a person is no proof that the document is there.
        ne(submissions.status, COUNTRY_INTEGRATION_SUBMISSION_STATUS.STATED),
        eq(documents.kind, kind),
      ),
    )
    .limit(1);
  return found?.documentId ?? null;
}
