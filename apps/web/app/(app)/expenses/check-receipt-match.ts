import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { matchSupplier } from "@/lib/expenses/supplier-matching";
import {
  identityFromFields,
  isExisting,
  reconcileDocument,
} from "@/lib/documents";
import { matchView, type MatchView } from "./match-view";

/**
 * What the read of a receipt gave. It is client input, so it is parsed. A date,
 * amount or currency the model wrote oddly counts as not read, so the check
 * still runs on the rest.
 */
const receiptFieldsSchema = z.object({
  vendorName: z.string().max(200).nullable(),
  vendorVat: z.string().max(50).nullable(),
  documentNumber: z.string().max(100).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .catch(null),
  totalAmount: z
    .string()
    .regex(/^-?\d{1,12}(\.\d{1,4})?$/)
    .nullable()
    .catch(null),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .nullable()
    .catch(null),
});

/**
 * The supplier's tax ID: the one printed, or the saved contact's the form
 * would switch to when it only has the name (the same lookup as the upload).
 */
async function supplierTaxId(
  orgId: string,
  vat: string | null,
  name: string | null,
) {
  if (vat) return vat;
  const found = name ? await matchSupplier(orgId, null, name) : null;
  if (!found) return null;
  const [contact] = await db
    .select({ vatNumber: contacts.vatNumber })
    .from(contacts)
    .where(and(eq(contacts.id, found.contactId), eq(contacts.orgId, orgId)));
  return contact?.vatNumber ?? null;
}

export type ReceiptFields = z.input<typeof receiptFieldsSchema>;

export type CheckReceiptResult =
  | { success: true; match: MatchView | null }
  | { success: false; error: "invalid" };

/**
 * Checks what a receipt says against the organisation's documents before the
 * form is filled. Read only: no lock and no write. A waiting record is not
 * shown here: the save links it. Nothing is sent to a tax system.
 */
export async function runCheckReceiptMatch(
  session: {
    user: { id: string };
    org: { id: string; countryCode: string | null };
  },
  fields: unknown,
): Promise<CheckReceiptResult> {
  const parsed = receiptFieldsSchema.safeParse(fields);
  if (!parsed.success) return { success: false, error: "invalid" };
  const f = parsed.data;
  const { org } = session;
  const decision = await reconcileDocument(
    org.id,
    identityFromFields(
      {
        direction: "purchase",
        docType: Number(f.totalAmount) < 0 ? "credit_note" : "invoice",
        partyTaxId: await supplierTaxId(org.id, f.vendorVat, f.vendorName),
        partyName: f.vendorName,
        number: f.documentNumber,
        issueDate: f.date,
        // Without a currency the form keeps the user's own: nothing to compare.
        currency: f.currency,
        amount: f.totalAmount,
      },
      org.countryCode,
    ),
  );
  if (!isExisting(decision)) return { success: true, match: null };
  return {
    success: true,
    match: await matchView(org.id, session.user.id, decision),
  };
}
