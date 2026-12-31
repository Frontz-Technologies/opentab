import { and, eq, isNull, sql } from "drizzle-orm";
import {
  inboundDocuments,
  INBOUND_DOCUMENT_DIRECTION,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { ReadRecord } from "./classify-extraction";
import { settleStoredRow } from "./ingest";
import { withOrgLock } from "./lock";
import { orgCurrencyOf } from "./org-currency";
import { documentTaxIdKey } from "./tax-id-key";
import { numberColumnsOf } from "./stored-identity";
import { READ_STATE } from "./read-state";
import { markSourceSettled, setReadStateSql } from "./staged";
import { sourceRecordSchema, type IngestOutcome } from "./types";

export type CompleteOutcome = IngestOutcome | { kind: "not_found" };

/** The currency a file is taken to be in when none was read on it. */
export const fileCurrencyOf = (orgId: string) => orgCurrencyOf(db, orgId);

/**
 * Stores model-read content on an unread row, then links, flags or drafts.
 * Guarded update: a repeated or parallel call returns duplicate. Another org's
 * row, or any other source, is not_found. Throws ZodError when the reading is
 * not storable; caller sees unreadable.
 */
export async function completeSourceRecord(
  orgId: string,
  inboundDocumentId: string,
  read: ReadRecord,
  /** `paidProofOf` the reading; a later retry books it from the row. */
  paidProof: string | null = null,
  /** The file asks for money and shows no proof: a copy of a paid bill that does is asked about. */
  demands = false,
): Promise<CompleteOutcome> {
  return withOrgLock(orgId, async () => {
    const [row] = await db
      .select({
        externalRef: inboundDocuments.externalRef,
      })
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
        ),
      );
    if (!row?.externalRef) return { kind: "not_found" };
    const record = sourceRecordSchema.parse({
      source: INBOUND_DOCUMENT_SOURCE.MAILBOX,
      direction: INBOUND_DOCUMENT_DIRECTION.PURCHASE,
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
      .update(inboundDocuments)
      .set({
        kind: record.kind,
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
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(inboundDocuments.id, inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.source, INBOUND_DOCUMENT_SOURCE.MAILBOX),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
          isNull(inboundDocuments.amount),
        ),
      )
      .returning();
    if (!updated) return { kind: "duplicate", inboundDocumentId };
    const outcome = await settleStoredRow(orgId, updated);
    if (outcome.kind !== "unmatched" && outcome.kind !== "duplicate") {
      await markSourceSettled(orgId, inboundDocumentId);
    }
    return outcome;
  });
}
