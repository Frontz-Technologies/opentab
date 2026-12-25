import { and, eq, sql } from "drizzle-orm";
import { inboundDocuments, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { UsableFields } from "./classify-extraction";
import { withOrgLock } from "./lock";
import { documentTaxIdKey } from "./tax-id-key";
import { numberColumnsOf } from "./stored-identity";
import { READ_STATE, type StoredReadState } from "./read-state";
import { setReadStateSql, unread } from "./staged";

const PLAIN_AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * The total a half-read file showed, kept in `raw_payload_json.read.total`.
 * The `amount` column stays empty: a row with an amount counts as read.
 */
export function savedTotal(payload: unknown): string | null {
  const total = (payload as { read?: { total?: unknown } } | null)?.read?.total;
  return typeof total === "string" && PLAIN_AMOUNT.test(total) ? total : null;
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
    const state = setReadStateSql(READ_STATE.INCOMPLETE);
    const rows = await db
      .update(inboundDocuments)
      .set({
        ...(fields.kind ? { kind: fields.kind } : {}),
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
                org?.countryCode,
              ),
            }
          : {}),
        ...(fields.documentNumber
          ? numberColumnsOf(fields.documentNumber)
          : {}),
        rawPayloadJson: fields.amount
          ? sql`jsonb_set(${state}, '{read,total}', to_jsonb(${fields.amount}::text))`
          : state,
        updatedAt: new Date(),
      })
      .where(
        and(
          unread(orgId, id),
          sql`coalesce(${inboundDocuments.rawPayloadJson} -> 'read' ->> 'state', 'pending') in (${sql.join(
            from.map((s) => sql`${s}`),
            sql`, `,
          )})`,
        ),
      )
      .returning({ id: inboundDocuments.id });
    return rows.length === 1;
  });
}
