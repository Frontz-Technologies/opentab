// `linkStoredCredits` runs at the end of every sync run and links supplier
// credits and the ones whose parent arrived later, or is our own and was never
// read back. Nothing here sends anything to the tax authority.

import { and, eq, ne, sql } from "drizzle-orm";
import {
  documentLinks,
  documents,
  INBOX_ITEM_SOURCE,
  inboxItems,
  type InboxItemSource,
} from "@opentab/db/schema";
import { InvalidLinkError, PeriodClosedError } from "@/lib/books";
import { inOrg } from "@/lib/tenancy";
import { linkCredit, parentsOfReferences, type CreditKind } from "@/lib/inbox";

/** Where credits come from: a sale credit note is one we issued, a supplier credit either. */
const CREDIT_SOURCES: [CreditKind, InboxItemSource][] = [
  ["credit_note", INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOX_ITEM_SOURCE.MYDATA_RECEIVED],
];

async function linkStoredOfKind(
  orgId: string,
  kind: CreditKind,
  source: InboxItemSource,
): Promise<void> {
  const marksOf = sql`(${inboxItems.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices')`;
  const open = await inOrg({ orgId }, (db) =>
    db
      .select({
        id: documents.id,
        payableTotal: documents.payableTotal,
        marks: sql<string[]>`${marksOf}`,
      })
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
          eq(documents.kind, kind),
          ne(documents.status, "void"),
          sql`jsonb_typeof(${marksOf}) = 'array'`,
          sql`(select count(*) from ${documentLinks} dl where dl.org_id = ${orgId} and dl.from_document_id = ${documents.id} and dl.type = 'credits') < jsonb_array_length(${marksOf})`,
        ),
      ),
  );
  for (const credit of open) {
    try {
      await inOrg({ orgId }, async (tx) => {
        const parents = await parentsOfReferences(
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
export async function linkStoredCredits(orgId: string): Promise<void> {
  for (const [kind, source] of CREDIT_SOURCES) {
    await linkStoredOfKind(orgId, kind, source);
  }
}
