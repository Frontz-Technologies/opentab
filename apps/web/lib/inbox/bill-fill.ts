import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  documentLineTaxes,
  DOCUMENT_FLAG_KIND,
  type Document,
  type InboxItem,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  InvalidContentError,
  Money,
  PeriodClosedError,
  updateBill,
  updateDocument,
  type ContentInput,
  type HeaderChanges,
} from "@/lib/books";
import { closeStaleDoubts } from "./payment-doubt";
import { lockBill, type Tx } from "./link";
import type { PreparedVatFill } from "./missing-vat";
import { amountsEditedByPerson } from "./person-edit";

/**
 * A bill that may still take the VAT its record states: booked as recorded at
 * no VAT, its amounts never edited by a person, and nobody confirmed there is
 * none. A payment or a category is no such edit. `withheld` is what the record
 * says is withheld: a row of that amount was stated already and stays.
 */
export async function canFillBillVat(
  db: Pick<Db, "select">,
  orgId: string,
  bill: Pick<Document, "id" | "status" | "amountsMode" | "vatTotal">,
  withheld?: string | null,
): Promise<boolean> {
  if (bill.status !== "booked" || bill.amountsMode !== "recorded") return false;
  if (!new Money(bill.vatTotal).isZero()) return false;
  const taxes = await db
    .select({
      taxType: documentLineTaxes.taxType,
      amount: documentLineTaxes.amount,
    })
    .from(documentLineTaxes)
    .where(
      and(
        eq(documentLineTaxes.orgId, orgId),
        eq(documentLineTaxes.documentId, bill.id),
      ),
    );
  // A fee or another withheld amount was stated already: the lines are not bare.
  const other = taxes.filter((t) => t.taxType !== "vat");
  if (other.some((t) => t.taxType !== "withholding")) return false;
  const stated = other.reduce((sum, t) => sum.plus(t.amount), new Money(0));
  if (!stated.isZero() && !stated.eq(withheld ?? 0)) return false;
  if (await amountsEditedByPerson(db, orgId, bill.id)) return false;
  const [confirmed] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, bill.id),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.VAT_ZERO_CONFIRMED),
      ),
    )
    .limit(1);
  return !confirmed;
}

/** What stated lines leave owed: VAT and charges added, withholding off. */
export function owedBy({
  lines,
}: PreparedVatFill["content"]): InstanceType<typeof Money> {
  return lines.reduce(
    (sum, line) =>
      line.taxes.reduce(
        (s, t) =>
          t.taxType === "withholding" ? s.minus(t.amount) : s.plus(t.amount),
        sum.plus(line.netAmount),
      ),
    new Money(0),
  );
}

/** Writes new lines on a bill or a supplier credit, a payment following. */
export async function writeBillContent(
  tx: Tx,
  orgId: string,
  bill: Pick<Document, "id" | "kind">,
  content: ContentInput,
  changes?: HeaderChanges,
): Promise<void> {
  const edit = { orgId, documentId: bill.id, content, changes };
  if (bill.kind !== "bill") {
    await updateDocument(tx, edit);
    return;
  }
  // Only a followed payment can end here; a merge's moving one is not yet rewritten.
  let followed = false;
  await updateBill(tx, { ...edit, paymentFollowed: () => (followed = true) });
  if (followed) await closeStaleDoubts(tx, orgId);
}

/**
 * Splits a bill into net and VAT from its record, in the link's transaction.
 * The amount owed stays: false, and nothing written, when the record's lines
 * less what it withholds do not add up to it, the currency differs, or the bill
 * may not be filled.
 */
export async function fillBillVat(
  tx: Tx,
  orgId: string,
  billId: string,
  row: Pick<InboxItem, "currency" | "withheldAmount">,
  fill: Pick<PreparedVatFill, "content">,
): Promise<boolean> {
  const bill = await lockBill(tx, orgId, billId);
  const withheld = row.withheldAmount;
  if (!bill || !(await canFillBillVat(tx, orgId, bill, withheld))) return false;
  if (row.currency && row.currency.toUpperCase() !== bill.currencyCode) {
    return false;
  }
  if (!owedBy(fill.content).eq(bill.payableTotal)) return false;
  await writeBillContent(tx, orgId, bill, fill.content);
  return true;
}

/**
 * `fillBillVat` where the write must go on without it: in a closed period, or
 * one the books refuse, the bill stays as it is for the to-do list.
 */
export async function tryFillBillVat(
  ...args: Parameters<typeof fillBillVat>
): Promise<boolean> {
  try {
    return await fillBillVat(...args);
  } catch (err) {
    if (
      !(err instanceof PeriodClosedError) &&
      !(err instanceof InvalidContentError)
    ) {
      throw err;
    }
    return false;
  }
}
