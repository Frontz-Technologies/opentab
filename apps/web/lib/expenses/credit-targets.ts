import { and, desc, eq, isNull } from "drizzle-orm";
import { contacts, documents } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { creditedAmount, Money } from "@/lib/books";

/** The newest bills are the ones a supplier credit is likely for. */
const NEWEST = 100;

/**
 * The booked bills a new supplier credit can lower, newest first, each with
 * what it can still take: its payable total less the credits it has. A paid
 * bill is among them; the money then comes back from the supplier.
 */
export async function creditTargets(db: Db, orgId: string, billId?: string) {
  const rows = await db
    .select({
      id: documents.id,
      number: documents.number,
      issueDate: documents.issueDate,
      contactId: documents.contactId,
      contactName: contacts.displayName,
      supplierName: documents.counterpartyName,
      supplierTaxId: documents.counterpartyTaxId,
      currencyCode: documents.currencyCode,
      categoryId: documents.categoryId,
      payableTotal: documents.payableTotal,
    })
    .from(documents)
    .leftJoin(
      contacts,
      and(
        eq(contacts.orgId, documents.orgId),
        eq(contacts.id, documents.contactId),
      ),
    )
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.kind, "bill"),
        eq(documents.status, "booked"),
        isNull(documents.deletedAt),
        billId ? eq(documents.id, billId) : undefined,
      ),
    )
    .orderBy(desc(documents.issueDate), desc(documents.id))
    .limit(NEWEST);
  const targets = [];
  for (const row of rows) {
    const left = new Money(row.payableTotal).minus(
      await creditedAmount(db, orgId, row.id),
    );
    targets.push({
      ...row,
      supplierName: row.supplierName ?? row.contactName ?? "",
      supplierTaxId: row.supplierTaxId ?? "",
      left: left.toFixed(2),
    });
  }
  return targets;
}
