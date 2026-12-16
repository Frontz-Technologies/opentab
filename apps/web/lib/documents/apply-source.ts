import { and, eq, TransactionRollbackError } from "drizzle-orm";
import {
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_LINK_METHOD,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { lockExpense, writePreparedLineReplacement } from "@/lib/expenses";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { linkDocumentToExpense } from "./link";
import type { AfterLink } from "./missing-vat";
import { purchaseNeedsPerson, purchaseSupplier } from "./purchase";
import { prepareSourceOverwrite } from "./source-overwrite";

/**
 * "Use myDATA values": the record's own lines replace the expense's, in one
 * transaction. The same `prepareSourceOverwrite` the card used decides, on the
 * locked expense; a no is `unsupported` and nothing stays written.
 */
export async function overwriteWithSourceLines(
  orgId: string,
  flag: {
    id: string;
    kind: string;
    expenseId: string | null;
    inboundDocumentId: string | null;
  },
  status: string,
  afterLink?: AfterLink,
): Promise<ResolveFlagResult> {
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
  if (!doc) return { kind: "unsupported" };
  const isPurchase = (await purchaseSupplier(doc)) !== null;
  const needsPerson = await purchaseNeedsPerson(doc);
  const fill = afterLink?.prepare?.(doc) ?? null;

  const result = await db
    .transaction(async (tx) => {
      if (!(await closeFlag(tx, orgId, flag.id, status))) return "stale";
      const expense = await lockExpense(tx, orgId, expenseId);
      const overwrite = prepareSourceOverwrite({
        doc,
        isPurchase,
        needsPerson,
        expense,
        fill,
      });
      if (!expense || !overwrite) return tx.rollback();
      if (
        !doc.matchedExpenseId &&
        !(await linkDocumentToExpense(
          tx,
          orgId,
          doc,
          expenseId,
          INBOUND_DOCUMENT_LINK_METHOD.MANUAL,
        ))
      ) {
        return "stale_link";
      }
      const written = await writePreparedLineReplacement(
        tx,
        orgId,
        expenseId,
        overwrite.replacement,
        overwrite.total,
        { credit: overwrite.credit, setTotal: true },
      );
      if (!written) return tx.rollback();
      const [after] = await tx
        .select({ taxAmount: expenses.taxAmount })
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
      if (!after || !bookedVatAgrees(doc, after)) return tx.rollback();
      return "applied";
    })
    .catch((err: unknown) => {
      if (err instanceof TransactionRollbackError) return "unsupported";
      throw err;
    });
  if (result === "stale" || result === "stale_link") {
    return { kind: "not_found" };
  }
  if (result === "unsupported") return { kind: "unsupported" };
  return { kind: "resolved" };
}
