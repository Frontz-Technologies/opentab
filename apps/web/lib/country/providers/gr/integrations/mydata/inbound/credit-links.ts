// Links stored credits to the documents they name: a sale credit note to its
// invoices, a supplier credit to its bills. The sale builder links a new credit
// note at once; `linkStoredCredits` runs at the end of every sync run and links
// supplier credits and the ones whose parent arrived later, or is our own and
// was never read back. Nothing here sends anything to the tax authority.

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import {
  countryIntegrationSubmissions,
  documentLinks,
  documents,
  INBOUND_DOCUMENT_SOURCE,
  inboundDocuments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createDocumentLink,
  creditedAmount,
  InvalidLinkError,
  linkAmount,
  PeriodClosedError,
} from "@/lib/books";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Parent = { id: string; payableTotal: string };

/** Each kind of credit with the kind it lowers. */
const PARENT_KIND = {
  credit_note: "invoice",
  supplier_credit: "bill",
} as const;
type CreditKind = keyof typeof PARENT_KIND;

/**
 * The stored documents of the parent kind named by these MARKs: read from the
 * source, or our own submission of a document (which may be older than the
 * start date).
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
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        inArray(inboundDocuments.externalRef, marks),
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
 * `linkAmount`. Several (`named` counts the MARKs, also of documents not read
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

/** Where credits come from: a sale credit note is one we issued, a supplier credit either. */
const CREDIT_SOURCES: [CreditKind, string][] = [
  ["credit_note", INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED],
];

async function linkStoredOfKind(
  db: Db,
  orgId: string,
  kind: CreditKind,
  source: string,
): Promise<void> {
  const marksOf = sql`(${inboundDocuments.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices')`;
  const open = await db
    .select({
      id: documents.id,
      payableTotal: documents.payableTotal,
      marks: sql<string[]>`${marksOf}`,
    })
    .from(inboundDocuments)
    .innerJoin(
      documents,
      and(
        eq(documents.orgId, inboundDocuments.orgId),
        eq(documents.id, inboundDocuments.documentId),
      ),
    )
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.source, source),
        eq(documents.kind, kind),
        ne(documents.status, "void"),
        sql`jsonb_typeof(${marksOf}) = 'array'`,
        sql`(select count(*) from ${documentLinks} dl where dl.org_id = ${orgId} and dl.from_document_id = ${documents.id} and dl.type = 'credits') < jsonb_array_length(${marksOf})`,
      ),
    );
  for (const credit of open) {
    try {
      await db.transaction(async (tx) => {
        const parents = await parentsOfMarks(
          tx,
          orgId,
          kind,
          source,
          credit.marks,
        );
        await linkCredit(
          tx,
          orgId,
          credit,
          parents,
          new Set(credit.marks).size,
        );
      });
    } catch (e) {
      if (!(e instanceof PeriodClosedError || e instanceof InvalidLinkError)) {
        throw e;
      }
    }
  }
}

/**
 * Links every stored credit whose named document is stored and not linked yet.
 * Each credit has its own transaction: a refusal (closed period, over-credit)
 * leaves it unlinked for the next run and is no error.
 */
export async function linkStoredCredits(db: Db, orgId: string): Promise<void> {
  for (const [kind, source] of CREDIT_SOURCES) {
    await linkStoredOfKind(db, orgId, kind, source);
  }
}
