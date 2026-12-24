import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { selectContactsWithVat, withVatNumber } from "@/lib/contacts";
import { draftTotalsOf } from "@/lib/expenses";
import { isExisting, reconcileDocument } from "@/lib/documents";
import { matchView, type MatchView } from "./match-view";
import { identityOfTyped } from "./typed-expense";

/**
 * The form as Save would send it once the read receipt is filled in. Client
 * input, so parsed; a date that is not a real day counts as not read, so the
 * rest of the check still runs.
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

const hasNoRate = (item: unknown) => {
  const rate = (item as { taxRate?: unknown } | null)?.taxRate;
  return typeof rate === "string" && rate.trim() === "";
};

export type ReceiptForm = z.input<typeof receiptFormSchema>;

export type CheckReceiptResult =
  | { success: true; match: MatchView | null }
  | { success: false; error: "invalid" };

/**
 * Checks the form a read receipt would give, before it is filled in. Read only:
 * no lock, no write, nothing sent to a tax system. A waiting record is not
 * shown here; the save links it.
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
  // The draft check refuses an empty rate, so a line the document gave none
  // for is counted at 0 here, and `unrated` below keeps its VAT unknown.
  const drafted = f.items.length
    ? draftTotalsOf(
        f.items.map((i, n) => ({
          // The form sends no sort order; the totals do not depend on it.
          sortOrder: n,
          ...(i as object),
          ...(hasNoRate(i) ? { taxRate: "0" } : {}),
        })),
        f.usesInclusiveTax,
      )
    : { total: null, taxAmount: null };
  if (!drafted) return { success: false, error: "invalid" };
  // A line whose rate the document did not show would count as 0% here: its VAT
  // is unknown, and so is the total when prices exclude it.
  const unrated = f.items.some(hasNoRate);
  const totals = {
    total: unrated && !f.usesInclusiveTax ? null : drafted.total,
    taxAmount: unrated ? null : drafted.taxAmount,
  };
  const [contact] = f.contactId
    ? await selectContactsWithVat(db, org.countryCode, {
        displayName: contacts.displayName,
      })
        .where(and(eq(contacts.id, f.contactId), eq(contacts.orgId, org.id)))
        .then((rows) => rows.map(withVatNumber))
    : [];
  const decision = await reconcileDocument(
    db,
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
