import { and, eq } from "drizzle-orm";
import {
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { closeFlag } from "./close-flag";
import { canDraftWithRealRate } from "./draft-expense";
import { identityOfRow } from "./identity";
import type { NotDraftableReason } from "./draft-source-record";
import { linkDocumentToExpense, type Tx } from "./link";
import { canonicalFromDecision } from "./match";
import { reconcileDocument } from "./reconcile";
import { withOrgLock } from "./lock";
import { SOURCE_RECORD_KIND } from "./types";
import type { ResolveFlagResult } from "./flags";

/**
 * The provider's builder for a received credit note settled by a person. It
 * runs `onBooked` in its own transaction after the booking, so the flag closes
 * with the expense or not at all. A document it cannot book comes back
 * `refused` with the reason; nothing is booked then.
 */
export type FlagBuild = (
  row: InboundDocument,
  onBooked: (tx: Tx) => Promise<void>,
) => Promise<
  | { expenseId: string }
  | { flagIds: string[] }
  | { refused: NotDraftableReason }
>;

/** Thrown inside the booking when the flag is no longer open: rolls it back. */
class FlagGoneError extends Error {}

/**
 * "Not a duplicate" on a supplier credit note: the provider's builder books
 * the negative expense, as a sync with no flag would, and closes the flag in
 * the same transaction (a booking without the close, or the close without the
 * booking, cannot happen). The row is read again in the organisation's turn;
 * one that is no longer waiting, or whose flag was closed meanwhile, is
 * `not_found`.
 */
export async function bookCreditNoteNotDuplicate(
  orgId: string,
  flag: { id: string; inboundDocumentId: string; expenseId: string | null },
  build: FlagBuild,
): Promise<ResolveFlagResult> {
  return withOrgLock(orgId, async (): Promise<ResolveFlagResult> => {
    const [row] = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, flag.inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
        ),
      );
    if (
      !row ||
      row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED ||
      row.matchedExpenseId ||
      row.matchedInvoiceId ||
      row.matchedCreditNoteId
    ) {
      return { kind: "not_found" };
    }
    // A sibling of the same UID or MARK may already hold these values: link to
    // it. Never to the expense the person just rejected. 3d moves this to
    // `settleByMatch`.
    const match = canonicalFromDecision(
      await reconcileDocument(orgId, identityOfRow(row), {
        includeWaiting: false,
      }),
    );
    if (
      match.kind === "linked" &&
      match.target.type === "expense" &&
      (match.method === INBOUND_DOCUMENT_LINK_METHOD.UID ||
        match.method === INBOUND_DOCUMENT_LINK_METHOD.MARK) &&
      match.target.id !== flag.expenseId
    ) {
      const target = match.target.id;
      try {
        await db.transaction(async (tx) => {
          const closed = await closeFlag(
            tx,
            orgId,
            flag.id,
            DOCUMENT_FLAG_STATUS.RESOLVED,
          );
          if (
            !closed ||
            !(await linkDocumentToExpense(tx, orgId, row, target, match.method))
          ) {
            throw new FlagGoneError();
          }
        });
      } catch (err) {
        if (err instanceof FlagGoneError) return { kind: "not_found" };
        throw err;
      }
      return { kind: "created", expenseId: target };
    }
    const usable = await canDraftWithRealRate(orgId, {
      currency: row.currency,
      issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
    });
    if (!usable) return { kind: "unsupported", reason: "currency" };
    let built;
    try {
      built = await build(row, async (tx) => {
        if (
          !(await closeFlag(tx, orgId, flag.id, DOCUMENT_FLAG_STATUS.RESOLVED))
        ) {
          throw new FlagGoneError();
        }
      });
    } catch (err) {
      if (err instanceof FlagGoneError) return { kind: "not_found" };
      throw err;
    }
    if ("refused" in built) {
      return { kind: "unsupported", reason: built.refused };
    }
    // The builder raised its own flag: this one stays for the person.
    if ("flagIds" in built) {
      return { kind: "unsupported", reason: "amount_mismatch" };
    }
    return { kind: "created", expenseId: built.expenseId };
  });
}

/**
 * A received credit note a sync would have booked: a purchase with no review
 * reason. Any other row (an issued one, one a person must review) goes to the
 * same checks as every other draft.
 */
export async function isReceivedCreditNote(
  orgId: string,
  docId: string,
): Promise<boolean> {
  const [doc] = await db
    .select({
      kind: inboundDocuments.kind,
      direction: inboundDocuments.direction,
      reviewReason: inboundDocuments.reviewReason,
    })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, docId), eq(inboundDocuments.orgId, orgId)),
    );
  return (
    doc?.kind === SOURCE_RECORD_KIND.CREDIT_NOTE &&
    doc.direction === "purchase" &&
    doc.reviewReason === null
  );
}
