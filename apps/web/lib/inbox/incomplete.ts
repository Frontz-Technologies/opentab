import { and, eq, sql } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_DIRECTION,
  organisations,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { UsableFields } from "./classify-extraction";
import { withOrgLock } from "./lock";
import { documentTaxIdKey } from "./tax-id-key";
import { numberColumnsOf } from "./stored-identity";
import { READ_STATE, type StoredReadState } from "./read-state";
import { setReadStateSql, unread } from "./staged";
import { documentKindOf } from "./document-kind";
import { SOURCE_RECORD_KIND } from "./types";

const PLAIN_AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * The total a half-read file showed, kept in `raw_payload_json.read.total`.
 * The `amount` column stays empty: a row with an amount counts as read.
 */
export function savedTotal(payload: unknown): string | null {
  const total = (payload as { read?: { total?: unknown } } | null)?.read?.total;
  return typeof total === "string" && PLAIN_AMOUNT.test(total) ? total : null;
}

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/** The proof of payment approved when the file was read (`paidProofOf`), in `raw_payload_json.read.paidProof`. */
export function savedPaidProof(payload: unknown): string | null {
  const read = (payload as { read?: { paidProof?: unknown } } | null)?.read;
  return textOf(read?.paidProof);
}

/** Whether a file that shows no proof of payment asks for money, in `raw_payload_json.read.paymentDemand`. */
export function savedPaymentDemand(payload: unknown): boolean {
  const read = (payload as { read?: { paymentDemand?: unknown } } | null)?.read;
  return read?.paymentDemand === true;
}

/** The words a half-read file showed, in `raw_payload_json.read.quote`: shown to the person, never a payment. */
export function savedPaymentQuote(payload: unknown): string | null {
  const read = (payload as { read?: { quote?: unknown } } | null)?.read;
  return textOf(read?.quote);
}

/**
 * Marks an unread row incomplete, keeping usable reading fields so "Create
 * expense" starts from them. Only rows in `from` states change; false when
 * nothing changed. Takes the organisation's turn.
 */
export async function saveIncompleteReading(
  orgId: string,
  id: string,
  fields: UsableFields,
  from: readonly StoredReadState[],
): Promise<boolean> {
  return withOrgLock(orgId, async () => {
    const [org] = await db
      .select({ countryCode: organisations.countryCode })
      .from(organisations)
      .where(eq(organisations.id, orgId));
    if (!org) throw new Error("Organisation not found");
    let read = setReadStateSql(READ_STATE.INCOMPLETE);
    for (const [key, value] of [
      ["total", fields.amount],
      ["quote", fields.paymentQuote],
    ]) {
      if (!value) continue;
      read = sql`jsonb_set(${read}, ARRAY['read', ${key}::text], to_jsonb(${value}::text))`;
    }
    const rows = await db
      .update(inboxItems)
      .set({
        ...(fields.kind
          ? {
              kind: documentKindOf(INBOX_ITEM_DIRECTION.PURCHASE, fields.kind),
              isReceipt: fields.kind === SOURCE_RECORD_KIND.RECEIPT,
            }
          : {}),
        ...(fields.issueDate ? { issueDate: fields.issueDate } : {}),
        ...(fields.currency ? { currency: fields.currency } : {}),
        ...(fields.counterpartyName
          ? { counterpartyName: fields.counterpartyName }
          : {}),
        ...(fields.counterpartyTaxId
          ? {
              counterpartyTaxId: documentTaxIdKey(
                fields.counterpartyTaxId,
                null,
                org.countryCode,
              ),
            }
          : {}),
        ...(fields.documentNumber
          ? numberColumnsOf(fields.documentNumber)
          : {}),
        rawPayloadJson: read,
        updatedAt: new Date(),
      })
      .where(
        and(
          unread(orgId, id),
          sql`coalesce(${inboxItems.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
            from.map((s) => sql`${s}`),
            sql`, `,
          )})`,
        ),
      )
      .returning({ id: inboxItems.id });
    return rows.length === 1;
  });
}
