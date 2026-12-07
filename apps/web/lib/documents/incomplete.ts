import { and, eq, sql } from "drizzle-orm";
import { inboundDocuments, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import type { UsableFields } from "./classify-extraction";
import { withOrgLock } from "./lock";
import { normalizeDocumentNumber, normalizeTaxId } from "./normalize-number";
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
 * Marks an unread row `incomplete` and keeps what was usable from the
 * reading, so "Create expense" starts from it instead of 0.00 with no
 * supplier. Only a row still in one of the `from` states changes. False when
 * it changed nothing. Takes the organisation's turn, like the other writers
 * of a stored row.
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
              counterpartyTaxId: normalizeTaxId(
                fields.counterpartyTaxId,
                org?.countryCode,
              ),
            }
          : {}),
        ...(fields.documentNumber
          ? {
              documentNumber: fields.documentNumber,
              documentNumberNormalized: normalizeDocumentNumber(
                fields.documentNumber,
              ),
            }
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
