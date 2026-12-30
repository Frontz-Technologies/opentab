import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  documentLineTaxes,
  DOCUMENT_FLAG_KIND,
  type Document,
  type InboundDocument,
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
import type { PreparedLineReplacement } from "@/lib/expenses";
import { withWithholding } from "./bill-from-record";
import { lockBill, type Tx } from "./link";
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

/**
 * The record's lines (positive, VAT apart) as stated amounts of a bill, with
 * what the record says is withheld.
 */
export function recordedContent(
  replacement: PreparedLineReplacement,
  withheld: string | null,
): ContentInput {
  const content: Extract<ContentInput, { mode: "recorded" }> = {
    mode: "recorded",
    lines: replacement.items.map((item, i) => {
      const { netAmount, taxAmount } = replacement.lines[i];
      return {
        name: item.name,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        netAmount,
        taxes: [
          {
            taxType: "vat",
            categoryCode: new Money(item.taxRate).isZero() ? "Z" : "S",
            rate: item.taxRate,
            baseAmount: netAmount,
            amount: taxAmount,
          },
        ],
      };
    }),
  };
  return withWithholding(content, withheld);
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
  if (bill.kind === "bill") await updateBill(tx, edit);
  else await updateDocument(tx, edit);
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
  row: Pick<InboundDocument, "currency" | "withheldAmount">,
  replacement: PreparedLineReplacement,
): Promise<boolean> {
  const bill = await lockBill(tx, orgId, billId);
  const withheld = row.withheldAmount;
  if (!bill || !(await canFillBillVat(tx, orgId, bill, withheld))) return false;
  if (row.currency && row.currency.toUpperCase() !== bill.currencyCode) {
    return false;
  }
  const owed = new Money(replacement.total).minus(withheld ?? 0);
  if (!owed.eq(bill.payableTotal)) return false;
  const content = recordedContent(replacement, withheld);
  await writeBillContent(tx, orgId, bill, content);
  return true;
}

/**
 * `fillBillVat` where the write must go on without it: in a closed period, or
 * one the books refuse, the bill stays as it is for the to-do list.
 */
export async function tryFillBillVat(
  ...args: Parameters<typeof fillBillVat>
): Promise<void> {
  try {
    await fillBillVat(...args);
  } catch (err) {
    if (
      !(err instanceof PeriodClosedError) &&
      !(err instanceof InvalidContentError)
    ) {
      throw err;
    }
  }
}
