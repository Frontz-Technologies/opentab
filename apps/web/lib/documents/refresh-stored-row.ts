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
import { settleStoredRow, type IngestOptions } from "./ingest";
import { withOrgLock } from "./lock";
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
>;

/** Amounts are numeric(12,2): "100" and "100.00" are the same figure. */
const sameMoney = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && Number(a) === Number(b));

const isUnlinked = (row: InboundDocument) =>
  row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED &&
  !row.matchedExpenseId &&
  !row.matchedInvoiceId &&
  !row.matchedCreditNoteId;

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
    row.counterpartyTaxId !== identity.counterpartyTaxId
  );
}

/**
 * What a new read changes on a stored row, or null when nothing. The review
 * reason is stored on every row; `settle` is true when the amount or the
 * review reason changed on an unlinked row.
 */
function changesOf(
  row: InboundDocument,
  record: RefreshRecord,
  orgCountry: string | null,
) {
  const unlinked = isUnlinked(row);
  const reason = record.reviewReason ?? null;
  const settle =
    unlinked &&
    (!sameMoney(row.amount, record.amount) || row.reviewReason !== reason);
  const identity = storedIdentityOf(record, orgCountry);
  const sourceChanged = sourceDiffers(row, record, identity);
  const reasonChanged = row.reviewReason !== reason;
  if (!settle && !sourceChanged && !reasonChanged) return null;
  return {
    settle,
    set: {
      sourceGrossAmount: record.sourceGrossAmount ?? null,
      selfAssessedVat: record.selfAssessedVat ?? null,
      bookedVat: record.bookedVat ?? null,
      ...identity,
      reviewReason: reason,
      ...(unlinked ? { amount: record.amount } : {}),
    },
  };
}

/**
 * A myDATA record read again: the stored row takes the figures of the new
 * read, so rows stored by an older reader heal on the next sync. The row is
 * locked and written once, and only when a figure changed. The source columns
 * and the review reason are always refreshed; the amount only while no
 * document is linked (a link was decided on the old figures and stays). When
 * the amount or the reason changes on an unlinked row, the open flags the sync raised are deleted and the row is
 * settled again, review gate first. An ignored row is left alone. Never
 * touches an expense. Returns the outcome of the new settle, or null when
 * the row was not settled again. The caller holds the organisation's lock.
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
  const resettle = await db.transaction(async (tx) => {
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
    if (!changes.settle) return null;
    // The amount or the review reason changed: the cards of the old reading are stale.
    // Deleted, not closed: a closed card would stop the new reading from raising its own.
    await tx
      .delete(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.inboundDocumentId, id),
          eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
          inArray(documentFlags.kind, SYNC_FLAG_KINDS),
        ),
      );
    return updated;
  });
  return resettle ? settleStoredRow(orgId, resettle, options) : null;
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
