/**
 * The inbox's writers as a capability runs them: the plan first, then one
 * transaction on the shared db. For tests of what the writers decide.
 */
import { db } from "@/lib/db";
import {
  confirmNoVatWith,
  createBillFromRecord as book,
  ignoreSourceRecord as ignore,
  planBillFromRecord,
  planFlagBill,
  resolveFlag as resolve,
  type AfterLink,
  type FlagAction,
  type PrepareFromRow,
} from "@/lib/inbox";
import { isCredit } from "@/lib/inbox/document-kind";

type Context = NonNullable<Parameters<typeof resolve>[4]>;

/**
 * A record without a provider plan is drafted as a mailed one. A credit note
 * has no lines to negate without the provider.
 */
const asMailed: PrepareFromRow = async (row) => {
  if (isCredit(row.kind)) return { refused: "credit_note" };
  const { prepareBillOfRow } = await import("@/lib/inbox/settle-purchase");
  const { bill } = await prepareBillOfRow(row);
  return {
    content: bill.document.content!,
    internalNotes: null,
    issueDate: row.issueDate!,
    grossTotal: row.amount!,
    mismatch: false,
    paidOnSpot: false,
    supplier: row.counterpartyTaxId
      ? { taxId: row.counterpartyTaxId, name: row.counterpartyName }
      : null,
  };
};

export async function createBillFromRecord(
  orgId: string,
  inboxItemId: string,
  options: {
    closeFlagId?: string;
    rejectedDocumentId?: string | null;
    afterLink?: AfterLink;
    prepare?: PrepareFromRow;
  } = {},
) {
  const { prepare = asMailed, ...rest } = options;
  const plan = await planBillFromRecord(orgId, inboxItemId, prepare);
  return db.transaction((tx) =>
    book(tx, orgId, inboxItemId, { ...rest, plan }),
  );
}

export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
  afterLink?: AfterLink,
  context?: Omit<Context, "afterLink" | "plan">,
  prepare: PrepareFromRow = asMailed,
) {
  const plan =
    action === "not_duplicate"
      ? await planFlagBill(orgId, flagId, prepare)
      : null;
  return db.transaction((tx) =>
    resolve(tx, orgId, flagId, action, { ...context, afterLink, plan }),
  );
}

export const confirmNoVat = (orgId: string, billId: string) =>
  confirmNoVatWith(db, orgId, billId);

export const ignoreSourceRecord = (orgId: string, inboxItemId: string) =>
  db.transaction((tx) => ignore(tx, orgId, inboxItemId));
