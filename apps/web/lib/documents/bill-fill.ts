import { and, eq, isNotNull } from "drizzle-orm";
import {
  activities,
  documentFlags,
  documentLineTaxes,
  DOCUMENT_FLAG_KIND,
  type Document,
  type InboundDocument,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  Money,
  updateBill,
  updateDocument,
  type ContentInput,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import type { PreparedLineReplacement } from "@/lib/expenses";
import { lockBill, type Tx } from "./link";

/**
 * A bill that may still take the VAT its record states: booked as recorded at
 * no VAT, never edited by a person, and nobody confirmed there is none. A
 * payment does not count as an edit.
 */
export async function canFillBillVat(
  db: Pick<Db, "select">,
  orgId: string,
  bill: Pick<Document, "id" | "status" | "amountsMode" | "vatTotal">,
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
  // A fee or a withheld amount was stated already: the lines are not bare.
  if (taxes.some((t) => t.taxType !== "vat")) return false;
  const [edited] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(
      and(
        eq(activities.orgId, orgId),
        eq(activities.entityType, ENTITY_TYPE.DOCUMENT),
        eq(activities.entityId, bill.id),
        eq(activities.type, ACTIVITY_TYPE.DOCUMENT_UPDATED),
        isNotNull(activities.userId),
      ),
    )
    .limit(1);
  if (edited) return false;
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

/** The record's lines (positive, VAT apart) as stated amounts of a bill. */
export function recordedContent(
  replacement: PreparedLineReplacement,
): ContentInput {
  return {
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
}

/** Writes new lines on a bill or a supplier credit, a payment following. */
export async function writeBillContent(
  tx: Tx,
  orgId: string,
  bill: Pick<Document, "id" | "kind">,
  content: ContentInput,
): Promise<void> {
  const edit = { orgId, documentId: bill.id, content };
  if (bill.kind === "bill") await updateBill(tx, edit);
  else await updateDocument(tx, edit);
}

/**
 * Splits a bill into net and VAT from its record, in the link's transaction.
 * The amount owed stays: false, and nothing written, when the record's lines do
 * not add up to it, the currency differs, or the bill may not be filled.
 */
export async function fillBillVat(
  tx: Tx,
  orgId: string,
  billId: string,
  row: Pick<InboundDocument, "currency">,
  replacement: PreparedLineReplacement,
): Promise<boolean> {
  const bill = await lockBill(tx, orgId, billId);
  if (!bill || !(await canFillBillVat(tx, orgId, bill))) return false;
  if (row.currency && row.currency.toUpperCase() !== bill.currencyCode) {
    return false;
  }
  if (!new Money(replacement.total).eq(bill.taxInclusiveTotal)) return false;
  await writeBillContent(tx, orgId, bill, recordedContent(replacement));
  return true;
}
