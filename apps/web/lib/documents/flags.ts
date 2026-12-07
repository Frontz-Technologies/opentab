import { and, eq, TransactionRollbackError } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_LINK_METHOD,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { applySourceTotal } from "./apply-source";
import { isUuid } from "./ids";
import { linkDocumentToExpense, type Tx } from "./link";

const FLAG_ACTIONS = ["use_source", "keep", "dismiss"] as const;

export type FlagAction = (typeof FLAG_ACTIONS)[number];

export type ResolveFlagResult =
  | { kind: "resolved" }
  | { kind: "dismissed" }
  | { kind: "not_found" }
  | { kind: "unsupported" };

/**
 * Closes a flag only while it is still open in this org, so settling twice or
 * settling a dismissed flag changes nothing. Returns whether it closed.
 */
async function closeFlag(
  executor: Pick<typeof db, "update">,
  orgId: string,
  flagId: string,
  status: string,
): Promise<boolean> {
  const closed = await executor
    .update(documentFlags)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(documentFlags.id, flagId),
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    )
    .returning({ id: documentFlags.id });
  return closed.length > 0;
}

/**
 * Keeping the existing record or dismissing the flag settles the source row
 * too, so it does not linger as an unprocessed record.
 */
async function ignoreUnlinkedSource(
  orgId: string,
  inboundDocumentId: string,
  action: "keep" | "dismiss",
) {
  await db
    .update(inboundDocuments)
    .set({
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: action === "keep" ? "kept_existing" : "flag_dismissed",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inboundDocuments.id, inboundDocumentId),
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
      ),
    );
}

/**
 * Settles one open flag. `use_source` only applies to `amount_mismatch`
 * flags (any other kind is `unsupported`, nothing changes) and scales the expense and its items to the
 * source total and links the source row when it is not linked yet, with
 * method `manual`; it is `unsupported` when the currencies differ or the
 * expense total is zero. `keep` leaves the expense untouched and resolves.
 * `dismiss` closes the flag without a decision. `keep` and `dismiss` also
 * set an unlinked source row to IGNORED. Reads and writes are scoped to
 * `orgId`. `action` and `flagId` come from a caller and are checked at run
 * time: an unknown action is `unsupported` and changes nothing; an id that is
 * not a UUID is `not_found`.
 */
export async function resolveFlag(
  orgId: string,
  flagId: string,
  action: FlagAction,
): Promise<ResolveFlagResult> {
  if (!FLAG_ACTIONS.includes(action)) return { kind: "unsupported" };
  if (!isUuid(flagId)) return { kind: "not_found" };

  const [flag] = await db
    .select()
    .from(documentFlags)
    .where(and(eq(documentFlags.id, flagId), eq(documentFlags.orgId, orgId)));
  if (!flag || flag.status !== DOCUMENT_FLAG_STATUS.OPEN) {
    return { kind: "not_found" };
  }

  const status =
    action === "dismiss"
      ? DOCUMENT_FLAG_STATUS.DISMISSED
      : DOCUMENT_FLAG_STATUS.RESOLVED;

  if (action === "use_source") {
    if (
      flag.kind !== DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH ||
      !flag.expenseId ||
      !flag.inboundDocumentId
    ) {
      return { kind: "unsupported" };
    }
    const expenseId = flag.expenseId;
    const [doc] = await db
      .select()
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.id, flag.inboundDocumentId),
          eq(inboundDocuments.orgId, orgId),
        ),
      );
    if (!doc?.amount) return { kind: "unsupported" };

    const result = await db
      .transaction(async (tx) => {
        if (!(await closeFlag(tx, orgId, flagId, status))) return "stale";
        if (!(await applySourceTotal(tx, orgId, expenseId, doc))) {
          tx.rollback();
        }
        if (!doc.matchedExpenseId) {
          await linkDocumentToExpense(
            tx,
            orgId,
            doc,
            expenseId,
            INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
          );
        }
        return "applied";
      })
      .catch((err: unknown) => {
        if (err instanceof TransactionRollbackError) return "unsupported";
        throw err;
      });
    if (result === "stale") return { kind: "not_found" };
    if (result === "unsupported") return { kind: "unsupported" };
    return { kind: "resolved" };
  }

  if (!(await closeFlag(db, orgId, flagId, status))) {
    return { kind: "not_found" };
  }
  if (flag.inboundDocumentId) {
    await ignoreUnlinkedSource(orgId, flag.inboundDocumentId, action);
  }
  return { kind: action === "dismiss" ? "dismissed" : "resolved" };
}

/**
 * Opens an `amount_mismatch` flag for a drafted expense whose total cannot
 * follow the source document, so the user checks it on the to-do list. A flag
 * of this kind for the same source row, open or already handled, is never
 * raised twice. Meant to run in the same transaction as the draft.
 */
export async function raiseAmountMismatch(
  tx: Tx,
  orgId: string,
  target: {
    expenseId: string;
    inboundDocumentId: string;
    documentAmount: string;
    canonicalAmount: string;
  },
): Promise<void> {
  const [existing] = await tx
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, target.inboundDocumentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH),
      ),
    )
    .limit(1);
  if (existing) return;
  await tx.insert(documentFlags).values({
    orgId,
    kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
    expenseId: target.expenseId,
    inboundDocumentId: target.inboundDocumentId,
    detailJson: {
      documentAmount: target.documentAmount,
      canonicalAmount: target.canonicalAmount,
    },
  });
}

/**
 * Records that a zero-VAT expense is correct, so it never shows up as
 * `expense_missing_vat` again. Idempotent. Returns false when the expense is
 * not in the org.
 */
export async function confirmNoVat(
  orgId: string,
  expenseId: string,
): Promise<boolean> {
  if (!isUuid(expenseId)) return false;
  const [expense] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
  if (!expense) return false;

  const [existing] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.expenseId, expenseId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    );
  if (!existing) {
    await db.insert(documentFlags).values({
      orgId,
      kind: DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED,
      expenseId,
      status: DOCUMENT_FLAG_STATUS.RESOLVED,
    });
  }
  return true;
}
