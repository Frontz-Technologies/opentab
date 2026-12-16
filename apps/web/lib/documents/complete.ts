import { and, eq, isNull } from "drizzle-orm";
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
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
import { READ_STATE } from "./read-state";
import { markSourceSettled, setReadStateSql } from "./staged";
import { sourceRecordSchema, type IngestOutcome } from "./types";

export type CompleteOutcome = IngestOutcome | { kind: "not_found" };

/**
 * Fills a stored, unread mailbox row with what the model read, then links,
 * flags or drafts it exactly like a record that arrived whole. The guarded
 * update makes a repeated or parallel call a no-op (`duplicate`). A row of
 * another organisation, or any other source, is `not_found`. Throws a
 * ZodError when the reading is not a storable record; the caller treats that
 * as an unreadable file.
 */
export async function completeSourceRecord(
  orgId: string,
  inboundDocumentId: string,
  read: ReadRecord,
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
    const [updated] = await db
      .update(inboundDocuments)
      .set({
        kind: record.kind,
        amount: record.amount,
        currency: record.currency?.toUpperCase() ?? null,
        issueDate: record.issueDate,
        counterpartyName: record.counterpartyName ?? null,
        counterpartyTaxId: record.counterpartyTaxId
          ? normalizeTaxId(record.counterpartyTaxId, org?.countryCode)
          : null,
        documentNumber: record.documentNumber ?? null,
        bareNumber: record.documentNumber ?? null,
        documentNumberNormalized: record.documentNumber
          ? normalizeDocumentNumber(record.documentNumber)
          : null,
        rawPayloadJson: setReadStateSql(READ_STATE.DONE),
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
