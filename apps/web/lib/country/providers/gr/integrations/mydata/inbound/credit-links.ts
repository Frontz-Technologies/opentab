// Links stored credit notes to the invoices they name. The builder links a new
// credit note at once; `linkStoredCredits` runs at the end of every sync run and
// links the ones whose invoice arrived later, or is our own and was never read
// back. Nothing here sends anything to the tax authority.

import { and, eq, inArray, sql } from "drizzle-orm";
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
  PeriodClosedError,
  type Kind,
} from "@/lib/books";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";
import { fromCents, toCents, ZERO } from "./money-cents";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Parent = { id: string; payableTotal: string };

/**
 * What a credit note takes off one invoice: the smaller of its own payable
 * total and what the invoice can still take. Nothing left: null. A fee or tax
 * withheld that the credit note does not cover stays open.
 */
export function linkAmount(
  creditPayable: string,
  invoicePayable: string,
  alreadyCredited: string,
): string | null {
  const room = toCents(invoicePayable) - toCents(alreadyCredited);
  const credit = toCents(creditPayable);
  const amount = credit < room ? credit : room;
  return amount <= ZERO ? null : fromCents(amount);
}

/**
 * The stored invoices named by these MARKs: read from the source, or our own
 * submission of a document (which may be older than the start date).
 */
export async function invoicesOfMarks(
  tx: Tx,
  orgId: string,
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
        eq(documents.kind, "invoice"),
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
        eq(documents.kind, "invoice"),
      ),
    );
  return [...new Map([...read, ...own].map((p) => [p.id, p])).values()];
}

/**
 * Links a credit note to the invoices it names. One invoice: the amount of
 * `linkAmount`. Several (`named` counts the MARKs, also of invoices not read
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

/**
 * Links every stored sale credit note whose named invoice is stored and not
 * linked yet. Each credit note has its own transaction: a refusal (closed
 * period, over-credit) leaves it unlinked for the next run and is no error.
 * Runs only when both sale kinds are stored in `document`.
 */
export async function linkStoredCredits(
  db: Db,
  orgId: string,
  kinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<void> {
  if (!kinds.includes("invoice") || !kinds.includes("credit_note")) return;
  const marksOf = sql`(${inboundDocuments.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices')`;
  const source = INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED;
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
        eq(documents.kind, "credit_note"),
        sql`jsonb_typeof(${marksOf}) = 'array'`,
        sql`(select count(*) from ${documentLinks} dl where dl.org_id = ${orgId} and dl.from_document_id = ${documents.id} and dl.type = 'credits') < jsonb_array_length(${marksOf})`,
      ),
    );
  for (const credit of open) {
    try {
      await db.transaction(async (tx) => {
        const parents = await invoicesOfMarks(tx, orgId, source, credit.marks);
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
