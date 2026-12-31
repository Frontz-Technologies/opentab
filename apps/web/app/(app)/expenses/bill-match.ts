import { and, eq } from "drizzle-orm";
import { contacts, documents } from "@opentab/db/schema";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { isExisting, reconcileDocument } from "@/lib/documents";
import { saleFormFigures, type BillCheckValues } from "@/lib/entities";
import { inOrg } from "@/lib/tenancy";
import { matchView, type MatchView } from "./match-view";
import { identityOfTyped } from "./typed-expense";

type Session = {
  user: { id: string };
  org: { id: string; countryCode: string | null };
};

/** What the typed lines add up to; null where they do not say. */
function totalsOf(f: BillCheckValues) {
  if (f.lines.length === 0) return { total: null, taxAmount: null };
  // A line whose rate the document did not show: its VAT is unknown, and so is
  // the total when prices exclude it.
  const unrated = f.lines.some((l) => l.taxRate.trim() === "");
  const { totals } = saleFormFigures(
    f.lines.map((l) => ({ ...l, taxRate: l.taxRate || "0" })) as never,
    f.pricesIncludeTax,
    f.currencyCode,
  );
  const sign = f.kind === "supplier_credit" ? -1 : 1;
  const signed = (v: string) => (sign * Number(v)).toFixed(2);
  return {
    total: unrated && !f.pricesIncludeTax ? null : signed(totals.total),
    taxAmount: unrated ? null : signed(totals.taxAmount),
  };
}

/**
 * The panel for a typed expense, or a receipt just read, that the user may have
 * already; null when there is none. Read only. An open form that was saved
 * before (the answer was lost) is not compared with its own expense.
 */
export async function findBillMatch(
  session: Session,
  f: BillCheckValues,
): Promise<MatchView | null> {
  const { org } = session;
  const tenant = { orgId: org.id, userId: session.user.id };
  const decision = await inOrg(tenant, async (db) => {
    const [saved] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          eq(documents.orgId, org.id),
          eq(documents.importIdempotencyKey, `form:${f.attemptId}`),
        ),
      );
    if (saved) return null;
    const [contact] = f.contactId
      ? await selectContactsWithVat(db, org.countryCode, {
          displayName: contacts.displayName,
          countryCode: contacts.countryCode,
        })
          .where(and(eq(contacts.id, f.contactId), eq(contacts.orgId, org.id)))
          .then((rows) => rows.map(withVatNumber))
      : [];
    return reconcileDocument(
      db,
      org.id,
      identityOfTyped(
        {
          contactName: f.supplierName,
          contactVatNumber: f.supplierTaxId,
          contact: contact ?? null,
          supplierInvoiceNumber: f.number,
          expenseDate: f.issueDate || null,
          currencyCode: f.currencyCode,
          ...totalsOf(f),
        },
        org.countryCode,
      ),
    );
  });
  if (!decision || !isExisting(decision)) return null;
  return matchView(org.id, session.user.id, decision, f.receiptFields);
}
