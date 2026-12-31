import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_SOURCE,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { inOrg } from "@/lib/tenancy";
import { billHeldBy } from "./bill-draft";
import { matchingBill } from "./bill-inbox";
import { insertKeyedDraft } from "./claim";
import {
  draftKeyFor,
  hasRealRate,
  plannedTotals,
  type DraftPlan,
} from "./draft-expense";
import { orgCurrencyOf } from "./org-currency";
import type { PrepareFromRow } from "./draft-source-record";
import type { InboxBillResult } from "./bill-inbox";
import { isUuid } from "./ids";
import { takeOrgTurn } from "./lock";
import { prepareBillOfRow } from "./settle-purchase";

/** Who the person names on a record that names nobody. */
export interface NamedSupplier {
  contactId: string;
  name: string;
  taxId: string | null;
  country: string | null;
}

/** A record kept in the inbox because nobody is named to owe. */
const waitsForSupplier = (row: InboundDocument) =>
  row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED &&
  row.buildFailure === "supplier_required" &&
  row.reviewReason === null;

async function rowOfRecord(db: Db, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(inboundDocuments)
    .where(and(eq(inboundDocuments.id, id), eq(inboundDocuments.orgId, orgId)));
  return row;
}

/** A plan and the version of the record it was made from. */
export type RecordPlan = (DraftPlan | { refused: string }) & {
  plannedAt: Date;
};

/**
 * What the record's bill will hold, but for its supplier. It may ask for a
 * rate over the network, so it runs before the write, outside any
 * transaction. Null when the record does not wait for a supplier.
 */
export async function planRecordWithoutSupplier(
  orgId: string,
  inboundDocumentId: string,
  prepare: PrepareFromRow,
): Promise<RecordPlan | null> {
  if (!isUuid(inboundDocumentId)) return null;
  const found = await inOrg({ orgId }, async (db) => {
    const row = await rowOfRecord(db, orgId, inboundDocumentId);
    if (!row || !waitsForSupplier(row) || !row.issueDate) return null;
    const record = { ...row, issueDate: row.issueDate };
    return { row, record, base: await orgCurrencyOf(db, orgId) };
  });
  if (!found) return null;
  // A network call: after the scope closed.
  const { row } = found;
  const plannedAt = row.updatedAt;
  if (!(await hasRealRate(found.base, found.record))) {
    return { refused: "currency", plannedAt };
  }
  const plan =
    row.source === INBOUND_DOCUMENT_SOURCE.MAILBOX
      ? await prepareBillOfRow(row)
      : await prepare(row);
  return { ...plan, plannedAt };
}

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
  inboundDocumentId: string,
  input: {
    /** Null: the record does not wait for a supplier. */
    plan: (DraftPlan & { plannedAt: Date }) | null;
    supplier: () => Promise<NamedSupplier>;
    isNew?: boolean;
  },
): Promise<InboxBillResult> {
  if (!isUuid(inboundDocumentId)) return { kind: "not_found" };
  await takeOrgTurn(tx, orgId);
  const row = await rowOfRecord(tx, orgId, inboundDocumentId);
  if (!row) return { kind: "not_found" };
  if (row.documentId) return { kind: "booked", id: row.documentId, own: true };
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
        eq(documentFlags.inboundDocumentId, row.id),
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
    INBOUND_DOCUMENT_LINK_METHOD.NEW,
    { closeFlagId: card?.id },
  );
  if (typeof made !== "string") {
    throw new Error(`The record could not be booked: ${made.failed}`);
  }
  return { kind: "saved", id: made };
}
