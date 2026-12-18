import { z } from "zod";
import { identityFromFields, reconcileDocument } from "@/lib/documents";
import { matchView, type MatchView } from "./match-view";

/** What the read of a receipt gave. It is client input, so it is parsed. */
const receiptFieldsSchema = z.object({
  vendorName: z.string().max(200).nullable(),
  vendorVat: z.string().max(50).nullable(),
  documentNumber: z.string().max(100).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  totalAmount: z
    .string()
    .regex(/^-?\d{1,12}(\.\d{1,4})?$/)
    .nullable(),
  currency: z
    .string()
    .regex(/^[A-Za-z]{3}$/)
    .nullable(),
});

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
    org: { id: string; countryCode: string | null; defaultCurrency: string };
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
        partyTaxId: f.vendorVat,
        partyName: f.vendorName,
        number: f.documentNumber,
        issueDate: f.date,
        // A receipt without a currency fills nothing: the form keeps this one.
        currency: f.currency ?? org.defaultCurrency,
        amount: f.totalAmount,
      },
      org.countryCode,
    ),
  );
  const shown =
    decision.kind === "review" ||
    (decision.kind === "link" && decision.target.type !== "source");
  if (!shown) return { success: true, match: null };
  return {
    success: true,
    match: await matchView(org.id, session.user.id, decision),
  };
}
