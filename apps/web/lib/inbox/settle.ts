import { and, eq, isNull, ne } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  inboxItems,
  organisations,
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
import { cancelRow } from "./cancel-source";
import { cancelMarkOf } from "./stored-payload";
import type { IngestOptions } from "./ingest";
import { settlesAgain, type RefreshRecord } from "./refresh-stored-row";
import { linkRowToSaleDocument } from "./link";
import { RecordMovedError, takeOrgTurn } from "./lock";
import { findSubmittedSale } from "./match";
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

/** Links a row to the invoice or credit note a submitted MARK names; null when there is none. */
async function linkSubmitted(
  db: Db,
  orgId: string,
  row: InboxItem,
): Promise<IngestOutcome | null> {
  // The tax office returns a document OpenTab sent: link it, not a new one.
  if (row.kind === "supplier_credit") return null;
  const kind = row.kind === "credit_note" ? "credit_note" : "invoice";
  const id = await findSubmittedSale(db, orgId, row.externalRef, kind);
  if (!id) return null;
  const linked = await db.transaction((tx) =>
    linkRowToSaleDocument(tx, orgId, {
      kind,
      rowId: row.id,
      documentId: id,
      method: INBOX_ITEM_LINK_METHOD.MARK,
    }),
  );
  if (linked !== "linked") return null;
  const target = kind === "invoice" ? { invoiceId: id } : { creditNoteId: id };
  return { kind: "linked", inboxItemId: row.id, ...target };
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
  // Before the MARK is looked up: a person's MARK links only once answered.
  const ownCopy = await options.answerSent?.(db);
  const submitted = await linkSubmitted(db, orgId, row);
  if (submitted) return submitted;
  const kept = ownCopy ? { ...row, manualOnly: true } : row;
  return row.direction === INBOX_ITEM_DIRECTION.PURCHASE
    ? settlePurchaseIn(db, orgId, kept, pricing!, options)
    : settleSaleIn(db, orgId, kept, options);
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

/** The card the booking itself answers: it neither waits for it nor keeps it once decided. */
const cancelCard = (orgId: string, id: string) =>
  and(
    eq(documentFlags.orgId, orgId),
    eq(documentFlags.inboxItemId, id),
    eq(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
    eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
  );

async function hasOpenCard(db: Db, orgId: string, id: string) {
  const [card] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        ne(documentFlags.kind, DOCUMENT_FLAG_KIND.CANCELLED_IN_SOURCE),
      ),
    )
    .limit(1);
  return !!card;
}

/** The rate a stored row needs: a network call, so it runs before the write. Null for a sale or a decided row. */
export async function priceStoredRow(orgId: string, id: string) {
  const row = await inOrg({ orgId }, (db) => rowToSettle(db, orgId, id));
  return row ? priceOf(orgId, row) : null;
}

/** The rate a re-read record needs: its direction, day and currency over the stored ones. */
export async function priceCorrection(
  orgId: string,
  id: string,
  record: RefreshRecord,
  manualOnly?: boolean,
) {
  const [found] = await inOrg({ orgId }, (db) =>
    db
      .select({ row: inboxItems, country: organisations.countryCode })
      .from(inboxItems)
      .innerJoin(organisations, eq(organisations.id, inboxItems.orgId))
      .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id))),
  );
  if (!found) return null;
  const { row, country } = found;
  // A read that settles nothing asks for no rate.
  if (!settlesAgain(row, record, country, manualOnly)) return null;
  const { direction, currency, issueDate } = record;
  return priceOf(orgId, {
    ...row,
    direction,
    ...(currency !== undefined && {
      currency: currency?.toUpperCase() ?? null,
    }),
    ...(issueDate !== undefined && { issueDate }),
  });
}

/** The bill or sale an outcome names. */
export function documentOf(out: object): string | undefined {
  const ids = out as {
    expenseId?: string;
    invoiceId?: string;
    creditNoteId?: string;
  };
  return ids.expenseId ?? ids.invoiceId ?? ids.creditNoteId;
}

/** What the write made of a row; `unchanged` is one that is not to be settled. */
export type SettleResult = IngestOutcome | { kind: "unchanged" };

/** Links or drafts a stored row in one write under the organisation's turn; a row with an open card waits for the person. */
export async function settleInTurn(
  db: Db,
  orgId: string,
  id: string,
  pricing: Pricing | null,
  optionsFor: (row: InboxItem) => IngestOptions,
): Promise<SettleResult> {
  await takeOrgTurn(db, orgId);
  const row = await rowToSettle(db, orgId, id);
  if (!row || (await hasOpenCard(db, orgId, id))) return { kind: "unchanged" };
  const priced = row.direction === INBOX_ITEM_DIRECTION.PURCHASE;
  if (
    priced &&
    (!pricing ||
      row.currency !== pricing.currency ||
      (row.issueDate ?? pricing.date) !== pricing.date ||
      (await orgCurrencyOf(db, orgId)) !== pricing.base)
  ) {
    throw new RecordMovedError();
  }
  const outcome = await decide(db, orgId, row, pricing, optionsFor(row));
  if (!outcome) return { kind: "unmatched", inboxItemId: id };
  await db
    .update(inboxItems)
    .set({ toBeSettled: false })
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id)));
  // A row left as it is keeps its card.
  if (outcome.kind !== "unmatched" && outcome.kind !== "flagged") {
    await db.delete(documentFlags).where(cancelCard(orgId, id));
  }
  // The booking of a cancelled record and its cancellation are one write.
  if ("inboxItemId" in outcome && cancelMarkOf(row.rawPayloadJson)) {
    const documentId = documentOf(outcome);
    if (documentId) await cancelRow(db, orgId, id, documentId);
  }
  return outcome;
}
