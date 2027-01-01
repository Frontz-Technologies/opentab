import { and, eq, isNull } from "drizzle-orm";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { orgCurrencyOf } from "@/lib/books";
import { companyToday } from "./company-day";
import { billRate } from "./bill-draft";
import { isCredit } from "./document-kind";
import type { IngestOptions, StoredRow } from "./ingest";
import { linkRowToSaleDocument } from "./link";
import { RecordMovedError, takeOrgTurn } from "./lock";
import { findSubmittedInvoice } from "./match";
import { reviewInScope, settlePurchaseIn } from "./settle-purchase";
import { settleSaleIn } from "./settle-sale";
import type { IngestOutcome } from "./types";

/** The exchange rate of a purchase, and what it was asked for. */
export interface Pricing {
  currency: string | null;
  date: string;
  base: string;
  /** Null when there is no real rate: the row cannot be drafted now. */
  rate: { rate: string | null } | null;
}

/** A network call: it runs before the write's transaction. */
async function priceOf(orgId: string, row: InboxItem): Promise<Pricing | null> {
  if (row.direction !== INBOX_ITEM_DIRECTION.PURCHASE) return null;
  const known = await inOrg({ orgId }, async (db) => ({
    currency: row.currency,
    date: row.issueDate ?? (await companyToday(db, orgId)),
    base: await orgCurrencyOf(db, orgId),
  }));
  const rate = await billRate(known.base, known.currency, known.date);
  return { ...known, rate };
}

/** Links a row to the invoice a submitted MARK names; null when there is none. */
async function linkSubmitted(
  db: Db,
  orgId: string,
  row: InboxItem,
): Promise<IngestOutcome | null> {
  // The tax office returns an invoice OpenTab sent: link it, not a new document.
  if (isCredit(row.kind)) return null;
  const invoiceId = await findSubmittedInvoice(db, orgId, row.externalRef);
  if (!invoiceId) return null;
  const linked = await db.transaction((tx) =>
    linkRowToSaleDocument(tx, orgId, {
      kind: "invoice",
      rowId: row.id,
      documentId: invoiceId,
      method: INBOX_ITEM_LINK_METHOD.MARK,
    }),
  );
  return linked === "linked"
    ? { kind: "linked", inboxItemId: row.id, invoiceId }
    : null;
}

/** Null when nothing is decided and the row stays to be settled. */
async function decide(
  db: Db,
  orgId: string,
  row: InboxItem,
  pricing: Pricing | null,
  options: IngestOptions,
): Promise<IngestOutcome | null> {
  // A record with a stored review reason is never handled by a machine.
  if (row.reviewReason !== null) {
    return reviewInScope(db, orgId, row, options);
  }
  const submitted = await linkSubmitted(db, orgId, row);
  if (submitted) return submitted;
  return pricing
    ? settlePurchaseIn(db, orgId, row, pricing, options)
    : settleSaleIn(db, orgId, row, options);
}

/** The row while a sync may still settle it: unlinked and undecided. */
async function rowToSettle(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, orgId),
        eq(inboxItems.id, id),
        eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
        isNull(inboxItems.documentId),
        eq(inboxItems.toBeSettled, true),
      ),
    );
  return row ?? null;
}

async function hasOpenCard(db: Db, orgId: string, id: string) {
  const [card] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .limit(1);
  return !!card;
}

/**
 * Matches a stored row against what the user has (link or flag), then drafts,
 * in one transaction under the organisation's turn; null when the row is not to
 * be settled. A refusal that throws (`BuildError`) writes nothing, and the row
 * stays to be settled.
 */
export async function settleStoredRow(
  orgId: string,
  given: StoredRow,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  const pricing = await priceOf(orgId, given);
  return inOrg({ orgId }, async (db) => {
    await takeOrgTurn(db, orgId);
    const row = await rowToSettle(db, orgId, given.id);
    if (!row) return null;
    if (
      pricing &&
      (row.currency !== pricing.currency ||
        (row.issueDate ?? pricing.date) !== pricing.date ||
        (await orgCurrencyOf(db, orgId)) !== pricing.base)
    ) {
      throw new RecordMovedError();
    }
    const outcome = await decide(db, orgId, row, pricing, options);
    if (!outcome) return { kind: "unmatched", inboxItemId: row.id } as const;
    await db
      .update(inboxItems)
      .set({ toBeSettled: false })
      .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, row.id)));
    return outcome;
  });
}

/** Settles a row an earlier run left behind (a crash, a busy turn, no rate); a card stops it. */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  const row = await inOrg({ orgId }, async (db) =>
    (await hasOpenCard(db, orgId, rowId))
      ? null
      : rowToSettle(db, orgId, rowId),
  );
  return row ? settleStoredRow(orgId, row, options) : null;
}
