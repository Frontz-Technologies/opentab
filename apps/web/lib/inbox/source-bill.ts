import type { NewDocument } from "@/lib/books";
import type { SourceParty } from "@/lib/contacts";
import type { InboxItem } from "@opentab/db/schema";
import { raiseAmountMismatch } from "./amount-mismatch";
import type { DraftPlan } from "./draft-expense";
import { prepareBillOfRow } from "./settle-purchase";

/** What a provider reads in a stored record about its bill: plain data. */
export interface SourceBill {
  content: NonNullable<NewDocument["content"]>;
  internalNotes: string | null;
  /** The issue date and gross total the record states, for a row without them. */
  issueDate: string;
  grossTotal: string;
  /** The record's lines do not add up to its total: a person is asked. */
  mismatch: boolean;
  paidOnSpot: boolean;
  supplier: SourceParty | null;
}

/**
 * The plan of the bill of a record a provider read, without a write. Books the
 * record's own VAT, so the link skips the VAT agreement check.
 */
export async function planSourceBill(
  row: InboxItem,
  read: SourceBill,
): Promise<DraftPlan> {
  const { bill } = await prepareBillOfRow({
    ...row,
    issueDate: row.issueDate ?? read.issueDate,
  });
  return {
    bill: {
      document: {
        ...bill.document,
        contactId: null,
        content: read.content,
        internalNotes: read.internalNotes,
      },
      // Not while the amount is in doubt: the card asks a person about it.
      paid: !read.mismatch && read.paidOnSpot ? { origin: "record" } : null,
    },
    supplier: read.supplier,
    trusted: true,
    afterInsert: read.mismatch
      ? async (tx, draft) => {
          await raiseAmountMismatch(tx, row.orgId, {
            documentId: draft.id,
            inboxItemId: row.id,
            documentAmount: row.amount ?? read.grossTotal,
            canonicalAmount: draft.total,
            documentVat: row.bookedVat,
            canonicalVat: draft.taxAmount,
            reason: "lines_differ",
          });
        }
      : undefined,
  };
}
