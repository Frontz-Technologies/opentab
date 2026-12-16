import { and, asc, eq, TransactionRollbackError } from "drizzle-orm";
import {
  expenseItems,
  expenses,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_LINK_METHOD,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { recordActivityInTx } from "@/lib/activities";
import {
  ACTIVITY_TYPE,
  ENTITY_TYPE,
  type ExpenseLinesReplacedPayload,
} from "@/lib/entities";
import { lockExpense, writePreparedLineReplacement } from "@/lib/expenses";
import { bookedVatAgrees } from "./booked-vat";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { linkDocumentToExpense } from "./link";
import type { AfterLink } from "./missing-vat";
import { purchaseNeedsPerson, purchaseSupplier } from "./purchase";
import { prepareSourceOverwrite, type SourceChange } from "./source-overwrite";

const toCents = (v: string) => Math.round(Number(v) * 100);
const sameAmount = (a: string, b: string) => toCents(a) === toCents(b);

/** Who chose it, and what they were shown (see `sourceChangeSchema`). */
export interface OverwriteContext {
  userId: string;
  /** The dialog's amounts: the write happens only if they still hold. */
  expected: SourceChange;
}

/** The audit row's payload: the expense as it was (with its lines) and as it is now. */
function replacedPayload(
  docId: string,
  before: {
    subtotal: string;
    taxAmount: string;
    total: string;
    usesInclusiveTax: boolean;
  },
  after: { subtotal: string; taxAmount: string; total: string },
  oldLines: ExpenseLinesReplacedPayload["oldLines"],
): ExpenseLinesReplacedPayload {
  return {
    inboundDocumentId: docId,
    oldSubtotal: before.subtotal,
    oldVat: before.taxAmount,
    oldTotal: before.total,
    oldUsesInclusiveTax: before.usesInclusiveTax,
    newSubtotal: after.subtotal,
    newVat: after.taxAmount,
    newTotal: after.total,
    oldLines,
  };
}

type Outcome = Exclude<
  ResolveFlagResult["kind"],
  "dismissed" | "created" | "invalid"
>;

/**
 * "Use myDATA values": the record's own lines replace the expense's, in one
 * transaction that takes its locks in the order of a link (record row, flag,
 * expense). The same `prepareSourceOverwrite` the card used decides on the
 * locked values; no is `unsupported`. Amounts that differ from what the dialog
 * showed are `changed`: the expense half is compared first, so an edit of the
 * expense is `changed` whatever else it did. Any failure undoes the link, the
 * flag, the lines and the audit row, and leaves the flag open.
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
  afterLink: AfterLink | undefined,
  context: OverwriteContext,
): Promise<ResolveFlagResult> {
  if (
    flag.kind !== DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH ||
    !flag.expenseId ||
    !flag.inboundDocumentId
  ) {
    return { kind: "unsupported" };
  }
  const expenseId = flag.expenseId;
  const docId = flag.inboundDocumentId;
  const { expected, userId } = context;

  let outcome: Outcome = "resolved";
  await db
    .transaction(async (tx) => {
      const fail = (kind: Outcome): never => {
        outcome = kind;
        return tx.rollback();
      };
      const [doc] = await tx
        .select()
        .from(inboundDocuments)
        .where(
          and(
            eq(inboundDocuments.id, docId),
            eq(inboundDocuments.orgId, orgId),
          ),
        )
        .for("update");
      if (!doc) return fail("not_found");
      if (!(await closeFlag(tx, orgId, flag.id, status))) {
        return fail("not_found");
      }
      const expense = await lockExpense(tx, orgId, expenseId);
      if (!expense) return fail("unsupported");
      if (
        !(
          sameAmount(expected.expenseTotal, expense.total) &&
          sameAmount(expected.expenseVat, expense.taxAmount)
        )
      ) {
        return fail("changed");
      }
      const overwrite = prepareSourceOverwrite({
        doc,
        isPurchase: (await purchaseSupplier(doc)) !== null,
        needsPerson: await purchaseNeedsPerson(doc),
        expense,
        fill: afterLink?.prepare?.(doc) ?? null,
      });
      if (!overwrite) return fail("unsupported");
      if (
        !(
          sameAmount(expected.recordTotal, overwrite.total) &&
          sameAmount(expected.recordVat, overwrite.taxAmount)
        )
      ) {
        return fail("changed");
      }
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
        return fail("not_found");
      }
      const oldLines = await tx
        .select({
          name: expenseItems.name,
          description: expenseItems.description,
          quantity: expenseItems.quantity,
          unitPrice: expenseItems.unitPrice,
          taxRate: expenseItems.taxRate,
          taxAmount: expenseItems.taxAmount,
          lineTotal: expenseItems.lineTotal,
        })
        .from(expenseItems)
        .where(eq(expenseItems.expenseId, expenseId))
        .orderBy(asc(expenseItems.sortOrder));
      const written = await writePreparedLineReplacement(
        tx,
        orgId,
        expenseId,
        overwrite.replacement,
        overwrite.total,
        { credit: overwrite.credit, setTotal: true },
      );
      if (!written) return fail("unsupported");
      const [after] = await tx
        .select({
          subtotal: expenses.subtotal,
          taxAmount: expenses.taxAmount,
          total: expenses.total,
        })
        .from(expenses)
        .where(and(eq(expenses.id, expenseId), eq(expenses.orgId, orgId)));
      if (!after || !bookedVatAgrees(doc, after)) return fail("unsupported");
      await recordActivityInTx(tx, {
        orgId,
        entityType: ENTITY_TYPE.EXPENSE,
        entityId: expenseId,
        userId,
        type: ACTIVITY_TYPE.EXPENSE_LINES_REPLACED,
        payload: replacedPayload(doc.id, expense, after, oldLines),
      });
    })
    .catch((err: unknown) => {
      if (!(err instanceof TransactionRollbackError)) throw err;
    });
  return { kind: outcome };
}
