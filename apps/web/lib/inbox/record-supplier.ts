import { and, eq } from "drizzle-orm";
import { lockPeriods } from "@/lib/books";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { billHeldBy } from "./bill-draft";
import { matchingBill } from "./bill-inbox";
import { insertKeyedDraft } from "./claim";
import { draftKeyFor, plannedTotals, type DraftPlan } from "./draft-expense";
import type { PrepareFromRow } from "./draft-source-record";
import type { InboxBillResult } from "./bill-inbox";
import { isUuid } from "./ids";
import { cancelMarkOf } from "./stored-payload";
import { takeOrgTurn } from "./lock";
import { planRecord } from "./record-plan";

/** Who the person names on a record that names nobody. */
export interface NamedSupplier {
  contactId: string;
  name: string;
  taxId: string | null;
  country: string | null;
}

/** A record kept in the inbox because nobody is named to owe. */
const waitsForSupplier = (row: InboxItem) =>
  !cancelMarkOf(row.rawPayloadJson) &&
  row.status === INBOX_ITEM_STATUS.UNMATCHED &&
  row.buildFailure === "supplier_required" &&
  row.reviewReason === null;

async function rowOfRecord(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.id, id), eq(inboxItems.orgId, orgId)));
  return row;
}

/** The plan of a record that waits for a supplier, or null. */
export const planRecordWithoutSupplier = (
  orgId: string,
  inboxItemId: string,
  prepare: PrepareFromRow,
) => planRecord(orgId, inboxItemId, prepare, waitsForSupplier);

/**
 * Books the record as a bill of the supplier the person named and links it, in
 * the caller's transaction and the organisation's turn. `supplier` finds or
 * makes the contact there too, so a refusal leaves nothing behind. A bill that
 * holds the purchase already is named instead, unless `isNew`. The books'
 * refusals throw.
 */
export async function bookRecordForSupplier(
  tx: Db,
  orgId: string,
  inboxItemId: string,
  input: {
    /** Null: the record does not wait for a supplier. */
    plan: (DraftPlan & { plannedAt: Date }) | null;
    supplier: () => Promise<NamedSupplier>;
    isNew?: boolean;
  },
): Promise<InboxBillResult | { kind: "cancelled_at_source" }> {
  if (!isUuid(inboxItemId)) return { kind: "not_found" };
  await takeOrgTurn(tx, orgId);
  await lockPeriods(tx, orgId, "shared");
  const row = await rowOfRecord(tx, orgId, inboxItemId);
  if (!row) return { kind: "not_found" };
  if (row.documentId) return { kind: "booked", id: row.documentId, own: true };
  if (cancelMarkOf(row.rawPayloadJson)) return { kind: "cancelled_at_source" };
  const { plan } = input;
  if (!plan || !waitsForSupplier(row)) return { kind: "not_found" };
  // Read before the turn was taken: a sync may have changed the record since.
  if (row.updatedAt.getTime() !== plan.plannedAt.getTime()) {
    return { kind: "changed" };
  }
  // "Possibly a duplicate" is answered by naming who is owed.
  const [card] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, row.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  const key = draftKeyFor(row, { own: !!card });
  if ((await billHeldBy(tx, orgId, key))?.gone) return { kind: "not_found" };

  const supplier = await input.supplier();
  const document = {
    ...plan.bill.document,
    contactId: supplier.contactId,
    counterpartyName: supplier.name,
    counterpartyTaxId: supplier.taxId,
    counterpartyCountry: supplier.country,
  };
  const named: DraftPlan = { ...plan, bill: { ...plan.bill, document } };
  if (!input.isNew) {
    const total = row.amount ?? plannedTotals(named).total;
    const match = await matchingBill(tx, orgId, row.id, { document, total });
    if (match) return { kind: "booked", id: match };
  }
  const made = await insertKeyedDraft(
    tx,
    orgId,
    row,
    named,
    key,
    INBOX_ITEM_LINK_METHOD.NEW,
    { closeFlagId: card?.id },
  );
  if (typeof made !== "string") {
    throw new Error(`The record could not be booked: ${made.failed}`);
  }
  return { kind: "saved", id: made };
}
