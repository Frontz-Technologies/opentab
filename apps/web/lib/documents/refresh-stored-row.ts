import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  organisations,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockBillPayments } from "@/lib/books";
import { sameMoney } from "./draft-expense";
import { settleStoredRow, type IngestOptions } from "./ingest";
import { lockBill, type Tx } from "./link";
import { withOrgLock } from "./lock";
import { followOnBill } from "./refresh-bill";
import { storedIdentityOf } from "./stored-identity";
import type { IngestOutcome, SourceRecordInput } from "./types";

const MYDATA_SOURCES: string[] = [
  INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED,
  INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED,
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
>;

const isUnlinked = (row: InboundDocument) =>
  row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED &&
  !row.matchedExpenseId &&
  !row.documentId;

/** Whether the new read changes a source column (figures or identity). */
function sourceDiffers(
  row: InboundDocument,
  record: RefreshRecord,
  identity: ReturnType<typeof storedIdentityOf>,
) {
  return (
    !sameMoney(row.sourceGrossAmount, record.sourceGrossAmount ?? null) ||
    !sameMoney(row.selfAssessedVat, record.selfAssessedVat ?? null) ||
    !sameMoney(row.bookedVat, record.bookedVat ?? null) ||
    !sameMoney(row.withheldAmount, record.withheldAmount ?? null) ||
    row.sourceUid !== identity.sourceUid ||
    row.bareNumber !== identity.bareNumber ||
    row.direction !== identity.direction ||
    row.counterpartyName !== identity.counterpartyName ||
    row.counterpartyCountry !== identity.counterpartyCountry ||
    row.counterpartyTaxId !== identity.counterpartyTaxId
  );
}

/**
 * Returns what a new read changes on a stored row, or null when nothing. settle
 * is true when amount or review reason changed on an unlinked row.
 */
function changesOf(
  row: InboundDocument,
  record: RefreshRecord,
  orgCountry: string | null,
) {
  const unlinked = isUnlinked(row);
  const amountChanged = !sameMoney(row.amount, record.amount);
  const reason = record.reviewReason ?? null;
  const settle = unlinked && (amountChanged || row.reviewReason !== reason);
  const identity = storedIdentityOf(record, orgCountry);
  const sourceChanged = sourceDiffers(row, record, identity);
  const reasonChanged = row.reviewReason !== reason;
  if (!amountChanged && !sourceChanged && !reasonChanged) return null;
  return {
    settle,
    set: {
      sourceGrossAmount: record.sourceGrossAmount ?? null,
      selfAssessedVat: record.selfAssessedVat ?? null,
      bookedVat: record.bookedVat ?? null,
      ...identity,
      reviewReason: reason,
      amount: record.amount,
    },
  };
}

/** The bill of a linked row, locked before the row as every writer of the pair does. */
async function lockBillOfRow(tx: Tx, orgId: string, id: string) {
  const [peek] = await tx
    .select({ documentId: inboundDocuments.documentId })
    .from(inboundDocuments)
    .where(and(eq(inboundDocuments.orgId, orgId), eq(inboundDocuments.id, id)));
  if (!peek?.documentId) return null;
  await lockBillPayments(tx, orgId, peek.documentId);
  return lockBill(tx, orgId, peek.documentId);
}

/** Deletes the open cards of an earlier reading, not closes them: a closed card would stop a new one. */
const dropSyncCards = (tx: Tx, orgId: string, id: string) =>
  tx
    .delete(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, id),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
        inArray(documentFlags.kind, SYNC_FLAG_KINDS),
      ),
    );

/**
 * Refreshes a stored row from a re-read myDATA record; skips ignored rows. The
 * row always stores the new figures and keeps its link. An unlinked row whose
 * amount or review reason changed loses its open cards and is settled again. A
 * linked bill is never changed silently (followOnBill). Returns what came of it,
 * or null. The caller holds the org's lock; never touches an expense.
 */
export async function refreshStoredRowLocked(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  if (!MYDATA_SOURCES.includes(record.source)) return null;
  const own = and(
    eq(inboundDocuments.orgId, orgId),
    eq(inboundDocuments.id, id),
  );
  const done = await db.transaction(async (tx) => {
    const bill = await lockBillOfRow(tx, orgId, id);
    const [row] = await tx
      .select()
      .from(inboundDocuments)
      .where(own)
      .for("update");
    if (!row || row.status === INBOUND_DOCUMENT_STATUS.IGNORED) return null;
    const [org] = await tx
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const changes = changesOf(row, record, org?.countryCode ?? null);
    if (!changes) return null;
    const [updated] = await tx
      .update(inboundDocuments)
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
  return { kind: "flagged", inboundDocumentId: id, flagIds: [done.flagId!] };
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
