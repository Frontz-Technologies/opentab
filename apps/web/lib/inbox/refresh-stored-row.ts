import { isDeepStrictEqual } from "node:util";
import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  inboxItems,
  organisations,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  type InboxItem,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { lockDocument } from "@/lib/books";
import type { Db } from "@opentab/db";
import { sameMoney } from "./draft-expense";
import type { IngestOptions } from "./ingest";
import { lockBill, type Tx } from "./link";
import { takeOrgTurn } from "./lock";
import { cancelMarkOf, pdfStateAfterRead } from "./stored-payload";
import { followOnDocument } from "./refresh-bill";
import { isAheadOf } from "./card-figures";
import { numberColumnsOf, storedIdentityOf } from "./stored-identity";
import type { IngestOutcome, SourceRecordInput } from "./types";
import { documentKindOf, isCredit } from "./document-kind";
import { SOURCE_RECORD_KIND } from "./types";

const MYDATA_SOURCES: string[] = [
  INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
  INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
];

/** The flags a sync raises on a row; a person's own decisions are never open. */
const SYNC_FLAG_KINDS = [
  DOCUMENT_FLAG_KIND.SOURCE_REVIEW,
  DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
  DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
  DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
];

export type RefreshRecord = Pick<
  SourceRecordInput,
  | "source"
  | "amount"
  | "sourceGrossAmount"
  | "selfAssessedVat"
  | "bookedVat"
  | "reviewReason"
  | "direction"
  | "sourceUid"
  | "bareNumber"
  | "withheldAmount"
  | "counterpartyName"
  | "counterpartyTaxId"
  | "counterpartyCountry"
  | "rawPayload"
> &
  Partial<
    Pick<
      SourceRecordInput,
      | "kind"
      | "documentNumber"
      | "currency"
      | "issueDate"
      | "paidOnSpot"
      | "creditParkReason"
    >
  >;

const isUnlinked = (row: InboxItem) =>
  row.status === INBOX_ITEM_STATUS.UNMATCHED && !row.documentId;

/** The columns a read states as they are; one it does not state stays. */
function statedColumns(
  row: InboxItem,
  record: RefreshRecord,
  orgCountry: string,
) {
  const identity = storedIdentityOf(record, orgCountry);
  const { documentNumber, issueDate, currency } = record;
  const { paidOnSpot, creditParkReason } = record;
  const kind =
    record.kind ??
    (isCredit(row.kind)
      ? SOURCE_RECORD_KIND.CREDIT_NOTE
      : SOURCE_RECORD_KIND.INVOICE);
  return {
    // The identity's bareNumber is the source's own, so it comes after.
    ...(documentNumber !== undefined && numberColumnsOf(documentNumber)),
    ...identity,
    ...(issueDate !== undefined && { issueDate }),
    ...(paidOnSpot !== undefined && { paidOnSpot }),
    ...(creditParkReason !== undefined && { creditParkReason }),
    ...(currency !== undefined && {
      currency: currency?.toUpperCase() ?? null,
    }),
    kind: documentKindOf(identity.direction, kind),
    ...(record.kind && { isReceipt: kind === SOURCE_RECORD_KIND.RECEIPT }),
  };
}

/** Whether the new read changes a source column. */
function sourceDiffers(
  row: InboxItem,
  record: RefreshRecord,
  stated: ReturnType<typeof statedColumns>,
) {
  return (
    !sameMoney(row.sourceGrossAmount, record.sourceGrossAmount ?? null) ||
    !sameMoney(row.selfAssessedVat, record.selfAssessedVat ?? null) ||
    !sameMoney(row.bookedVat, record.bookedVat ?? null) ||
    !sameMoney(row.withheldAmount, record.withheldAmount ?? null) ||
    Object.entries(stated).some(
      ([column, value]) =>
        column !== "withheldAmount" && row[column as keyof InboxItem] !== value,
    )
  );
}

/** The new read's payload as stored, or null when it says nothing new. */
function newPayload(row: InboxItem, record: RefreshRecord) {
  if (!record.rawPayload) return null;
  // As the column keeps it: no undefined fields.
  const payload = JSON.parse(JSON.stringify(record.rawPayload));
  // Read under the row lock: a cancellation stored meanwhile stays.
  const mark = cancelMarkOf(row.rawPayloadJson);
  if (mark) payload.cancelledByMark ??= mark;
  return isDeepStrictEqual(row.rawPayloadJson, payload) ? null : payload;
}

/**
 * Returns what a new read changes on a stored row, or null when nothing. settle
 * is true when a fact it states changed on an unlinked row.
 */
function changesOf(row: InboxItem, record: RefreshRecord, orgCountry: string) {
  const unlinked = isUnlinked(row);
  const amountChanged = !sameMoney(row.amount, record.amount);
  const reason = record.reviewReason ?? null;
  const stated = statedColumns(row, record, orgCountry);
  const sourceChanged = sourceDiffers(row, record, stated);
  const reasonChanged = row.reviewReason !== reason;
  const settle = unlinked && (amountChanged || reasonChanged || sourceChanged);
  const payload = newPayload(row, record);
  if (!amountChanged && !sourceChanged && !reasonChanged && !payload) {
    return null;
  }
  return {
    settle,
    set: {
      sourceGrossAmount: record.sourceGrossAmount ?? null,
      selfAssessedVat: record.selfAssessedVat ?? null,
      bookedVat: record.bookedVat ?? null,
      ...stated,
      reviewReason: reason,
      amount: record.amount,
      ...(payload
        ? { rawPayloadJson: payload, ...pdfStateAfterRead(row, payload) }
        : {}),
    },
  };
}

/** Whether a read has an unlinked row settled again: a stated fact changed, or it is no longer match-only. */
export function settlesAgain(
  row: InboxItem,
  record: RefreshRecord,
  orgCountry: string,
  manualOnly: boolean | undefined,
) {
  const released = isUnlinked(row) && row.manualOnly && manualOnly === false;
  return !!changesOf(row, record, orgCountry)?.settle || released;
}

/** The live document of a linked row, locked before the row as every writer of the pair does. */
async function lockDocumentOfRow(tx: Tx, orgId: string, id: string) {
  const [peek] = await tx
    .select({ documentId: inboxItems.documentId })
    .from(inboxItems)
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id)));
  if (!peek?.documentId) return null;
  const bill = await lockBill(tx, orgId, peek.documentId);
  if (bill) return bill;
  // `lockBill` answers only a live bill: this is a sale, or nothing live.
  const doc = await lockDocument(tx, orgId, peek.documentId);
  return doc.deletedAt || doc.status === "void" ? null : doc;
}

/** Deletes the open cards of an earlier reading, not closes them: a closed card would stop a new one. */
const dropSyncCards = (tx: Tx, orgId: string, id: string) =>
  tx
    .delete(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        inArray(documentFlags.kind, SYNC_FLAG_KINDS),
      ),
    );

export type Correction =
  | { kind: "unchanged" | "updated" }
  /** The row is unlinked and changed: the caller settles it in the same write. */
  | { kind: "settle" }
  | Extract<IngestOutcome, { kind: "flagged" }>;

const countryOf = async (db: Db, orgId: string) => {
  const [org] = await db
    .select({ countryCode: organisations.countryCode })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  if (!org) throw new Error("Organisation not found");
  return org.countryCode;
};

/** The card for a read that could not be stored; the row stays as it was. */
export async function askUnstored(
  db: Db,
  orgId: string,
  id: string,
  record: RefreshRecord,
): Promise<void> {
  await takeOrgTurn(db, orgId);
  const document = await lockDocumentOfRow(db, orgId, id);
  const own = and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id));
  const [row] = await db.select().from(inboxItems).where(own);
  if (!document || !row) return;
  const changes = changesOf(row, record, await countryOf(db, orgId));
  if (!changes) return;
  const next = { ...row, ...changes.set } as InboxItem;
  const cards = await db
    .select({ detail: documentFlags.detailJson })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
      ),
    );
  // A card with these figures was raised, and maybe answered: every try fails.
  const asked = cards.some(({ detail }) => {
    return !isAheadOf(detail, next, document);
  });
  if (asked) return;
  await followOnDocument(db, orgId, document, row, next, undefined);
}

/** Stores a re-read myDATA record on its row and asks about what it changed. */
export async function correctInTurn(
  db: Db,
  orgId: string,
  id: string,
  record: RefreshRecord,
  manualOnly: boolean | undefined,
  optionsFor: (row: InboxItem) => IngestOptions,
): Promise<Correction> {
  const unchanged = { kind: "unchanged" } as const;
  if (!MYDATA_SOURCES.includes(record.source)) return unchanged;
  const own = and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id));
  await takeOrgTurn(db, orgId);
  const document = await lockDocumentOfRow(db, orgId, id);
  const [row] = await db.select().from(inboxItems).where(own).for("update");
  if (!row || row.status === INBOX_ITEM_STATUS.IGNORED) return unchanged;
  const orgCountry = await countryOf(db, orgId);
  const matchOnly = manualOnly ?? row.manualOnly;
  const changes = changesOf(row, record, orgCountry);
  if (!changes && matchOnly === row.manualOnly) return unchanged;
  const again = settlesAgain(row, record, orgCountry, manualOnly);
  const [updated] = await db
    .update(inboxItems)
    .set({
      ...changes?.set,
      manualOnly: matchOnly,
      ...(again && { toBeSettled: true, buildFailure: null }),
      updatedAt: new Date(),
    })
    .where(own)
    .returning();
  if (again) {
    await dropSyncCards(db, orgId, id);
    return { kind: "settle" };
  }
  if (!changes || !document) return { kind: "updated" };
  const flagId = await followOnDocument(
    db,
    orgId,
    document,
    row,
    updated,
    optionsFor(updated).afterLink,
  );
  return flagId
    ? { kind: "flagged", inboxItemId: id, flagIds: [flagId] }
    : { kind: "updated" };
}
