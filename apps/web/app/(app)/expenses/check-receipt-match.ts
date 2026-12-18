import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { contacts } from "@opentab/db/schema";
import { db } from "@/lib/db";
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
  /** The saved contact the upload matched; the form switches to it. */
  contactId: z.string().uuid().nullable().catch(null),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((d) => !Number.isNaN(Date.parse(d)))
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
 * The supplier's tax ID as the save will send it: the saved contact's when the
 * upload matched one (the form switches to it), else the one printed.
 */
async function supplierTaxId(
  orgId: string,
  contactId: string | null,
  printed: string | null,
) {
  if (!contactId) return printed;
  const [contact] = await db
    .select({ vatNumber: contacts.vatNumber })
    .from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.orgId, orgId)));
  return contact ? (contact.vatNumber ?? "") : printed;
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
        partyTaxId: await supplierTaxId(org.id, f.contactId, f.vendorVat),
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
