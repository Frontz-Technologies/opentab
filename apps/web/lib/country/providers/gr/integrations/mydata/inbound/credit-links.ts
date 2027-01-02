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
import type { SourceRecords } from "@opentab/country-kit";
import { inOrg } from "@/lib/tenancy";
import { createLogger } from "@/lib/logging";
import type { CreditKind } from "@/lib/inbox";

const log = createLogger("mydata-credit-links");

/** Where credits come from: a sale credit note is one we issued, a supplier credit either. */
const CREDIT_SOURCES: [CreditKind, InboxItemSource][] = [
  ["credit_note", INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED],
  ["supplier_credit", INBOX_ITEM_SOURCE.MYDATA_RECEIVED],
];

async function openCredits(
  orgId: string,
  kind: CreditKind,
  source: InboxItemSource,
): Promise<string[]> {
  const marksOf = sql`(${inboxItems.rawPayloadJson}::jsonb -> 'invoiceHeader' -> 'correlatedInvoices')`;
  const open = await inOrg({ orgId }, (db) =>
    db
      .select({ id: inboxItems.id })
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
          ne(documents.issuer, "opentab"),
          ne(documents.status, "void"),
          sql`jsonb_typeof(${marksOf}) = 'array'`,
          sql`(select count(*) from ${documentLinks} dl where dl.org_id = ${orgId} and dl.from_document_id = ${documents.id} and dl.type = 'credits') < jsonb_array_length(${marksOf})`,
        ),
      ),
  );
  return open.map((row) => row.id);
}

/**
 * Links every stored credit whose named document is stored and not linked yet,
 * one command each: a refusal or a failure leaves it for the next run. False at
 * a busy turn: the step stops there.
 */
export async function linkStoredCredits(
  orgId: string,
  records: SourceRecords,
): Promise<boolean> {
  for (const [kind, source] of CREDIT_SOURCES) {
    for (const id of await openCredits(orgId, kind, source)) {
      try {
        if ((await records.linkCredit(id)).kind === "busy") return false;
      } catch {
        // Ids only: never the record or the MARKs.
        log.warn("link credit failed", { inboxItemId: id });
      }
    }
  }
  return true;
}
