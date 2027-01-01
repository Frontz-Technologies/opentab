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
import { inOrg } from "@/lib/tenancy";
import { sameMoney } from "./draft-expense";
import { settleStoredRow, type IngestOptions } from "./ingest";
import { lockBill, type Tx } from "./link";
import { withOrgLock } from "./lock";
import { cancelMarkOf, pdfStateAfterRead } from "./stored-payload";
import { followOnBill } from "./refresh-bill";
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

type RefreshRecord = Pick<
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
 * is true when a column a card asks about changed on an unlinked row.
 */
function changesOf(row: InboxItem, record: RefreshRecord, orgCountry: string) {
  const unlinked = isUnlinked(row);
  const amountChanged = !sameMoney(row.amount, record.amount);
  const reason = record.reviewReason ?? null;
  const stated = statedColumns(row, record, orgCountry);
  // A card about the old number, day, currency or kind says nothing now.
  const restated = (
    ["documentNumber", "issueDate", "currency", "kind"] as const
  ).some((column) => column in stated && row[column] !== stated[column]);
  const settle =
    unlinked && (amountChanged || row.reviewReason !== reason || restated);
  const sourceChanged = sourceDiffers(row, record, stated);
  const reasonChanged = row.reviewReason !== reason;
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

/** The bill of a linked row, locked before the row as every writer of the pair does. */
async function lockBillOfRow(tx: Tx, orgId: string, id: string) {
  const [peek] = await tx
    .select({ documentId: inboxItems.documentId })
    .from(inboxItems)
    .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id)));
  if (!peek?.documentId) return null;
  return lockBill(tx, orgId, peek.documentId);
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

/**
 * Refreshes a stored row from a re-read myDATA record; skips ignored rows. The
 * row always stores the new figures and payload and keeps its link. An unlinked
 * row whose amount, review reason, number, day, currency or kind changed loses
 * its open cards and is settled again. A linked bill is never changed silently
 * (followOnBill). Returns what came of it, or null. The caller holds the org's
 * lock; never touches an expense.
 */
export async function refreshStoredRowLocked(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  if (!MYDATA_SOURCES.includes(record.source)) return null;
  const own = and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id));
  const done = await inOrg({ orgId }, async (tx) => {
    const bill = await lockBillOfRow(tx, orgId, id);
    const [row] = await tx.select().from(inboxItems).where(own).for("update");
    if (!row || row.status === INBOX_ITEM_STATUS.IGNORED) return null;
    const [org] = await tx
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    if (!org) throw new Error("Organisation not found");
    const changes = changesOf(row, record, org.countryCode);
    if (!changes) return null;
    const [updated] = await tx
      .update(inboxItems)
      .set({ ...changes.set, updatedAt: new Date() })
      .where(own)
      .returning();
    if (changes.settle) {
      await dropSyncCards(tx, orgId, id);
      return { resettle: updated };
    }
    if (!bill) return null;
    const flagId = await followOnBill(
      tx,
      orgId,
      bill,
      row,
      updated,
      options.afterLink,
    );
    return flagId ? { flagId } : null;
  });
  if (!done) return null;
  if (done.resettle) return settleStoredRow(orgId, done.resettle, options);
  return { kind: "flagged", inboxItemId: id, flagIds: [done.flagId!] };
}

/** `refreshStoredRowLocked` for a caller that does not hold the lock yet (the sync's repeat read). */
export function refreshStoredRow(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  return withOrgLock(orgId, () =>
    refreshStoredRowLocked(orgId, id, record, options),
  );
}
