import { and, eq, isNull, sql } from "drizzle-orm";
import { orgCurrencyOf } from "@/lib/books";
import {
  inboxItems,
  INBOX_ITEM_DIRECTION,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  organisations,
} from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import type { ReadRecord } from "./classify-extraction";
import { OrgLockTimeoutError, takeOrgTurn } from "./lock";
import { settleStoredRow } from "./settle";
import { documentTaxIdKey } from "./tax-id-key";
import { numberColumnsOf } from "./stored-identity";
import { READ_STATE } from "./read-state";
import { markSourceSettled, setReadStateSql } from "./staged";
import { sourceRecordSchema, type IngestOutcome } from "./types";
import { documentKindOf } from "./document-kind";
import { SOURCE_RECORD_KIND } from "./types";

export type CompleteOutcome =
  | IngestOutcome
  | { kind: "not_found" }
  /** The reading is saved; the turn was taken, so nothing is booked yet. */
  | { kind: "busy"; inboxItemId: string };

/** The currency a file is taken to be in when none was read on it. */
export const fileCurrencyOf = (orgId: string) =>
  inOrg({ orgId }, (db) => orgCurrencyOf(db, orgId));

/**
 * Stores model-read content on an unread row, then links, flags or drafts.
 * Guarded update: a repeated or parallel call returns duplicate. Another org's
 * row, or any other source, is not_found. Throws ZodError when the reading is
 * not storable; caller sees unreadable.
 */
export async function completeSourceRecord(
  orgId: string,
  inboxItemId: string,
  read: ReadRecord,
  /** `paidProofOf` the reading; a later retry books it from the row. */
  paidProof: string | null = null,
  /** The file asks for money and shows no proof: a copy of a paid bill that does is asked about. */
  demands = false,
): Promise<CompleteOutcome> {
  const stored = await inOrg({ orgId }, async (db) => {
    await takeOrgTurn(db, orgId);
    const [row] = await db
      .select({
        externalRef: inboxItems.externalRef,
      })
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.id, inboxItemId),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
        ),
      );
    if (!row?.externalRef) return { kind: "not_found" } as const;
    const record = sourceRecordSchema.parse({
      source: INBOX_ITEM_SOURCE.MAILBOX,
      direction: INBOX_ITEM_DIRECTION.PURCHASE,
      externalRef: row.externalRef,
      ...read,
    });
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    if (!org) throw new Error("Organisation not found");
    const done = setReadStateSql(READ_STATE.DONE);
    const [updated] = await db
      .update(inboxItems)
      .set({
        kind: documentKindOf(INBOX_ITEM_DIRECTION.PURCHASE, record.kind),
        isReceipt: record.kind === SOURCE_RECORD_KIND.RECEIPT,
        amount: record.amount,
        currency: record.currency?.toUpperCase() ?? null,
        issueDate: record.issueDate,
        counterpartyName: record.counterpartyName ?? null,
        counterpartyTaxId: record.counterpartyTaxId
          ? documentTaxIdKey(record.counterpartyTaxId, null, org.countryCode)
          : null,
        ...numberColumnsOf(record.documentNumber),
        // In one write with the amount: a crash between two would lose it.
        rawPayloadJson: paidProof
          ? sql`jsonb_set(${done}, '{read,paidProof}', to_jsonb(${paidProof}::text))`
          : demands
            ? sql`jsonb_set(${done}, '{read,paymentDemand}', 'true')`
            : done,
        toBeSettled: true,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inboxItems.id, inboxItemId),
          eq(inboxItems.orgId, orgId),
          eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
          eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
          isNull(inboxItems.amount),
        ),
      )
      .returning();
    return updated ?? ({ kind: "duplicate", inboxItemId } as const);
  });
  if (!("id" in stored)) return stored;
  let outcome;
  try {
    outcome = await settleStoredRow(orgId, stored);
  } catch (err) {
    if (err instanceof OrgLockTimeoutError) {
      return { kind: "busy", inboxItemId };
    }
    throw err;
  }
  if (!outcome) return { kind: "duplicate", inboxItemId };
  if (outcome.kind !== "unmatched" && outcome.kind !== "duplicate") {
    await inOrg({ orgId }, (db) => markSourceSettled(db, orgId, inboxItemId));
  }
  return outcome;
}
