// Links a credit to the documents it names: a sale credit note to its invoices,
// a supplier credit to its bills.

import { and, eq, inArray } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  documentLinks,
  documents,
  inboxItems,
} from "@opentab/db/schema";
import {
  createDocumentLink,
  creditedAmount,
  InvalidLinkError,
  linkAmount,
} from "@/lib/books";
import type { Tx } from "./link";

type Parent = { id: string; payableTotal: string };

/** Each kind of credit with the kind it lowers. */
const PARENT_KIND = {
  credit_note: "invoice",
  supplier_credit: "bill",
} as const;
export type CreditKind = keyof typeof PARENT_KIND;

/**
 * The stored documents of the parent kind named by these references of the
 * source: read from it, or our own submission of a document (which may be older
 * than the start date).
 */
export async function parentsOfMarks(
  tx: Tx,
  orgId: string,
  credit: CreditKind,
  source: string,
  marks: string[],
): Promise<Parent[]> {
  if (marks.length === 0) return [];
  const cols = { id: documents.id, payableTotal: documents.payableTotal };
  const read = await tx
    .select(cols)
    .from(inboxItems)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboxItems.orgId),
        eq(documents.id, inboxItems.documentId),
      ),
    )
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.source, source),
        inArray(inboxItems.externalRef, marks),
        eq(documents.kind, PARENT_KIND[credit]),
      ),
    );
  const own = await tx
    .select(cols)
    .from(countryIntegrationSubmissions)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, countryIntegrationSubmissions.orgId),
        eq(documents.id, countryIntegrationSubmissions.documentId),
      ),
    )
    .where(
      and(
        eq(countryIntegrationSubmissions.orgId, orgId),
        inArray(countryIntegrationSubmissions.externalId, marks),
        eq(documents.kind, PARENT_KIND[credit]),
      ),
    );
  return [...new Map([...read, ...own].map((p) => [p.id, p])).values()];
}

/**
 * Links a credit to the documents it names. One: the amount of
 * `linkAmount`. Several (`named` counts the references, also of documents not read
 * yet): no amount, the share of each is not known. A pair already linked or
 * refused is left.
 */
export async function linkCredit(
  tx: Tx,
  orgId: string,
  credit: { id: string; payableTotal: string },
  parents: Parent[],
  named: number,
): Promise<void> {
  const linked = await tx
    .select({ to: documentLinks.toDocumentId })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, credit.id),
        eq(documentLinks.type, "credits"),
      ),
    );
  for (const parent of parents.filter(
    (p) => !linked.some((l) => l.to === p.id),
  )) {
    try {
      await createDocumentLink(tx, {
        orgId,
        fromDocumentId: credit.id,
        toDocumentId: parent.id,
        type: "credits",
        amount:
          named > 1
            ? null
            : linkAmount(
                credit.payableTotal,
                parent.payableTotal,
                await creditedAmount(tx, orgId, parent.id),
              ),
      });
    } catch (e) {
      if (!(e instanceof InvalidLinkError)) throw e;
    }
  }
}
