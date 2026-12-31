import { raiseDoubtsAfterMerge } from "./payment-doubt";
import { and, asc, eq, ne, TransactionRollbackError } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  documentFlags,
  documentLines,
  documentLineTaxes,
  documents,
  inboundDocuments,
  DOCUMENT_FLAG_STATUS,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { recordActivityInTx } from "@/lib/activities";
import {
  InvalidContentError,
  InvalidLinkError,
  mergeBills,
  Money,
  PeriodClosedError,
  type ConfirmedPayments,
  type ContentInput,
  type TaxType,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { canFillBillVat, fillBillVat, writeBillContent } from "./bill-fill";
import { billGross } from "./bill-total";
import { closeFlag } from "./close-flag";
import type { ResolveFlagResult } from "./flags";
import { lockBill, type Tx } from "./link";
import type { AfterLink } from "./missing-vat";
import { amountsEditedByPerson } from "./person-edit";

/** Records and every other card about the newer bill now name the older one. */
async function moveRecordsAndCards(
  tx: Tx,
  orgId: string,
  ids: { keepId: string; dropId: string; flagId: string },
): Promise<InboundDocument[]> {
  const moved = await tx
    .update(inboundDocuments)
    .set({ documentId: ids.keepId, updatedAt: new Date() })
    .where(
      and(
        eq(inboundDocuments.orgId, orgId),
        eq(inboundDocuments.documentId, ids.dropId),
      ),
    )
    .returning();
  const ofDrop = (column: AnyPgColumn) =>
    and(
      eq(documentFlags.orgId, orgId),
      ne(documentFlags.id, ids.flagId),
      eq(column, ids.dropId),
    );
  await tx
    .update(documentFlags)
    .set({ documentId: ids.keepId })
    .where(ofDrop(documentFlags.documentId));
  await tx
    .update(documentFlags)
    .set({ relatedDocumentId: ids.keepId })
    .where(ofDrop(documentFlags.relatedDocumentId));
  return moved;
}

/** A document's stored lines as stated amounts, cent for cent. */
async function storedAmounts(
  tx: Tx,
  orgId: string,
  documentId: string,
): Promise<ContentInput> {
  const lines = await tx
    .select()
    .from(documentLines)
    .where(
      and(
        eq(documentLines.orgId, orgId),
        eq(documentLines.documentId, documentId),
      ),
    )
    .orderBy(asc(documentLines.position));
  const taxes = await tx
    .select()
    .from(documentLineTaxes)
    .where(
      and(
        eq(documentLineTaxes.orgId, orgId),
        eq(documentLineTaxes.documentId, documentId),
      ),
    );
  return {
    mode: "recorded",
    lines: lines.map((line) => ({
      name: line.name,
      description: line.description,
      productId: line.productId,
      unitCode: line.unitCode,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      netAmount: line.netAmount,
      taxes: taxes
        .filter((t) => t.lineId === line.id)
        .map((t) => ({
          taxType: t.taxType as TaxType,
          categoryCode: t.categoryCode,
          rate: t.rate,
          baseAmount: t.baseAmount,
          amount: t.amount,
          exemptionReasonCode: t.exemptionReasonCode,
          exemptionReasonText: t.exemptionReasonText,
          taxRateId: t.taxRateId,
        })),
    })),
  };
}

const billById = async (tx: Tx, orgId: string, id: string) =>
  (
    await tx
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
  )[0];

const refuseMerge = (why: string): never => {
  throw new InvalidContentError("cannot_merge", why);
};

/**
 * The bill that stays takes the newer one's lines for VAT or withheld tax that
 * only the newer one states, over the same total on the supplier's paper. One
 * that may not take them refuses the merge, as do different totals: nothing
 * stated is lost by voiding the bill that states it.
 */
async function keepStated(
  tx: Tx,
  orgId: string,
  keep: Document,
  drop: Document,
) {
  const owedDiffers = !new Money(keep.payableTotal).eq(drop.payableTotal);
  if (owedDiffers && billGross(keep) !== billGross(drop)) {
    refuseMerge("The two bills do not state the same total");
  }
  const vatArrives =
    new Money(keep.vatTotal).isZero() && !new Money(drop.vatTotal).isZero();
  const withheldArrives =
    owedDiffers && !new Money(drop.withholdingTotal).isZero();
  if (!vatArrives && !withheldArrives) return;
  if (!(await canFillBillVat(tx, orgId, keep, drop.withholdingTotal))) {
    refuseMerge("The bill that stays cannot take the lines of the other one");
  }
  const content = await storedAmounts(tx, orgId, drop.id);
  await writeBillContent(tx, orgId, keep, content, {
    pricesIncludeTax: drop.pricesIncludeTax,
  });
}

/** What the merge does outside the books, once both bills are locked. */
async function moveWithin(
  tx: Tx,
  orgId: string,
  ids: { keepId: string; dropId: string; flagId: string },
  afterLink?: AfterLink,
) {
  const moved = await moveRecordsAndCards(tx, orgId, ids);
  for (const row of moved.sort((a, b) => a.id.localeCompare(b.id))) {
    const fill = afterLink?.prepare?.(row);
    if (fill) {
      await fillBillVat(tx, orgId, ids.keepId, row, fill);
    }
  }
  const keep = await lockBill(tx, orgId, ids.keepId);
  if (keep) {
    await keepStated(tx, orgId, keep, await billById(tx, orgId, ids.dropId));
  }
}

/** The history of both bills says which one went into which. */
async function recordMerge(
  tx: Tx,
  orgId: string,
  ids: { keepId: string; dropId: string },
  userId: string | null,
) {
  for (const entityId of [ids.keepId, ids.dropId]) {
    const bill = await billById(tx, orgId, entityId);
    await recordActivityInTx(tx, {
      orgId,
      entityType: ENTITY_TYPE.DOCUMENT,
      entityId,
      userId,
      type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
      // `lines: false`: a merge is not a person's edit of the amounts.
      payload: {
        kind: bill.kind,
        action: "merged",
        lines: false,
        keptId: ids.keepId,
        voidedId: ids.dropId,
      },
    });
  }
}

/**
 * "Same document" on two bills: the older one stays and takes the newer one's
 * files, records, credits and payment, and the VAT or withheld tax it lacks.
 * All or nothing, in one transaction.
 */
export async function mergeSuggestedBills(
  db: Db,
  orgId: string,
  flag: { id: string; documentId: string; relatedDocumentId: string },
  afterLink?: AfterLink,
  userId: string | null = null,
  /** The typed payments the person confirmed: the one that stays and the one that goes. */
  confirmed?: ConfirmedPayments,
): Promise<ResolveFlagResult> {
  const ids = {
    keepId: flag.relatedDocumentId,
    dropId: flag.documentId,
    flagId: flag.id,
  };
  let edited = false;
  return db
    .transaction(async (tx): Promise<ResolveFlagResult> => {
      await mergeBills(tx, { orgId, ...ids, confirmed }, async () => {
        // Read under the locks: an edit saved just now is seen.
        edited = await amountsEditedByPerson(tx, orgId, ids.dropId);
        if (edited) tx.rollback();
        await moveWithin(tx, orgId, ids, afterLink);
      });
      await raiseDoubtsAfterMerge(tx, orgId, ids.keepId);
      const closed = await closeFlag(
        tx,
        orgId,
        flag.id,
        DOCUMENT_FLAG_STATUS.RESOLVED,
      );
      // Settled from another tab meanwhile: nothing of this stays.
      if (!closed) return tx.rollback();
      await recordMerge(tx, orgId, ids, userId);
      return { kind: "resolved" };
    })
    .catch((err: unknown): ResolveFlagResult => {
      if (err instanceof TransactionRollbackError) {
        return edited
          ? { kind: "unsupported", reason: "draft_edited" }
          : { kind: "not_found" };
      }
      if (err instanceof PeriodClosedError) {
        return { kind: "unsupported", reason: "build_period_closed" };
      }
      // Paid after the card was drawn: it is shown again, with the payment.
      if (
        err instanceof InvalidContentError &&
        err.code === "unconfirmed_payment"
      ) {
        return { kind: "payments_changed" };
      }
      if (
        err instanceof InvalidContentError ||
        err instanceof InvalidLinkError
      ) {
        return { kind: "unsupported", reason: "merge_refused" };
      }
      throw err;
    });
}
