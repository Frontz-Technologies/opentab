import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { draftTotalsOf } from "@/lib/expenses";
import { isExisting, reconcileDocument } from "@/lib/documents";
import { matchView, type MatchView } from "./match-view";
import { identityOfTyped } from "./typed-expense";

/**
 * The form as Save would send it once the read receipt is filled in. It is
 * client input, so it is parsed. A date that is not a real day counts as not
 * read, so the check still runs on the rest.
 */
const receiptFormSchema = z.object({
  contactId: z.string().uuid().nullable(),
  contactName: z.string().max(255),
  contactVatNumber: z.string().max(50),
  supplierInvoiceNumber: z.string().max(100),
  expenseDate: z.iso.date().nullable().catch(null),
  currencyCode: z.string().regex(/^[A-Za-z]{3}$/),
  usesInclusiveTax: z.boolean(),
  /** Differences whose value the receipt gave, so the panel can say so. */
  receiptFields: z
    .array(z.enum(["number", "date", "currency", "party", "amount", "vat"]))
    .max(6),
  items: z.array(z.unknown()).max(200),
});

export type ReceiptForm = z.input<typeof receiptFormSchema>;

export type CheckReceiptResult =
  | { success: true; match: MatchView | null }
  | { success: false; error: "invalid" };

/**
 * Checks the form a read receipt would give, before it is filled in, with the
 * same identity rule as Save (`identityOfTyped`). Read only: no lock and no
 * write. A waiting record is not shown here: the save links it. Nothing is
 * sent to a tax system.
 */
export async function runCheckReceiptMatch(
  session: {
    user: { id: string };
    org: { id: string; countryCode: string | null };
  },
  fields: unknown,
): Promise<CheckReceiptResult> {
  const parsed = receiptFormSchema.safeParse(fields);
  if (!parsed.success) return { success: false, error: "invalid" };
  const f = parsed.data;
  const { org } = session;
  // A form with no lines has no total yet; one with bad lines is not a form.
  const totals = f.items.length
    ? draftTotalsOf(f.items, f.usesInclusiveTax)
    : { total: null, taxAmount: null };
  if (!totals) return { success: false, error: "invalid" };
  const [contact] = f.contactId
    ? await db
        .select({
          displayName: contacts.displayName,
          vatNumber: contacts.vatNumber,
        })
        .from(contacts)
        .where(and(eq(contacts.id, f.contactId), eq(contacts.orgId, org.id)))
    : [];
  const decision = await reconcileDocument(
    org.id,
    identityOfTyped(
      {
        contactName: f.contactName,
        contactVatNumber: f.contactVatNumber,
        contact: contact ?? null,
        supplierInvoiceNumber: f.supplierInvoiceNumber,
        expenseDate: f.expenseDate,
        currencyCode: f.currencyCode,
        total: totals.total,
        taxAmount: totals.taxAmount,
      },
      org.countryCode,
    ),
  );
  if (!isExisting(decision)) return { success: true, match: null };
  return {
    success: true,
    match: await matchView(org.id, session.user.id, decision, f.receiptFields),
  };
}
