import { and, eq, isNotNull, ne, or } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
  documents,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { Kind } from "@/lib/books";
import { DOCUMENT_READ_KINDS } from "./read-kinds";

export type MatchTarget =
  | { type: "expense"; id: string; document?: true }
  | { type: "invoice"; id: string; document?: true }
  | { type: "credit_note"; id: string; document?: true };

/**
 * The invoice OpenTab sent under this MARK, if any: a row of `document` when
 * invoices are read from there, else the old invoice. Scoped to orgId.
 */
export async function findSubmittedInvoice(
  db: Db,
  orgId: string,
  mark: string | null,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<string | null> {
  const submissions = countryIntegrationSubmissions;
  const ofMark = and(
    eq(submissions.orgId, orgId),
    eq(submissions.externalId, mark ?? ""),
    // A MARK stated by a person is no proof that the document is there.
    ne(submissions.status, COUNTRY_INTEGRATION_SUBMISSION_STATUS.STATED),
  );
  if (documentKinds.includes("invoice")) {
    const [found] = await db
      .select({
        documentId: submissions.documentId,
        invoiceId: submissions.invoiceId,
      })
      .from(submissions)
      .leftJoin(
        documents,
        and(
          eq(documents.orgId, submissions.orgId),
          eq(documents.id, submissions.documentId),
        ),
      )
      .where(
        and(
          ofMark,
          or(
            and(
              isNotNull(submissions.documentId),
              eq(documents.kind, "invoice"),
            ),
            isNotNull(submissions.invoiceId),
          ),
        ),
      )
      // Nulls sort last: a submission of a document wins over one of an old invoice.
      .orderBy(submissions.documentId)
      .limit(1);
    return found?.documentId ?? found?.invoiceId ?? null;
  }
  const [submission] = await db
    .select({ invoiceId: submissions.invoiceId })
    .from(submissions)
    .where(and(ofMark, isNotNull(submissions.invoiceId)))
    .limit(1);
  return submission?.invoiceId ?? null;
}
