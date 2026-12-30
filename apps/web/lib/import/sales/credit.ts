import type { Db } from "@opentab/db";
import {
  createDocumentLinks,
  creditedAmount,
  lockDocuments,
  Money,
} from "@/lib/books";
import { SaleRefused } from "./refusal";

/**
 * Links an imported credit note to the invoice it names. The link amount is
 * computed here because books stores no amount for an external credit note
 * over the cap, which would leave the invoice looking uncredited.
 */
export async function linkCredit(
  tx: Db,
  input: {
    orgId: string;
    creditId: string;
    invoiceId: string | undefined;
    invoiceNumber: string;
  },
): Promise<void> {
  const { orgId, creditId, invoiceId, invoiceNumber } = input;
  if (invoiceId === undefined)
    throw new SaleRefused("errorCreditInvoice", { number: invoiceNumber });
  const [credit, invoice] = await lockDocuments(tx, orgId, [
    creditId,
    invoiceId,
  ]);
  if (
    invoice.deletedAt !== null ||
    invoice.status !== "issued" ||
    invoice.currencyCode !== credit.currencyCode ||
    invoice.contactId !== credit.contactId ||
    invoice.kind !== "invoice"
  )
    throw new SaleRefused("errorCreditInvoice", { number: invoiceNumber });
  if (credit.issuer === "opentab" && invoice.issuer !== "opentab")
    throw new SaleRefused("errorCreditDraft", { number: invoiceNumber });
  const left = new Money(invoice.payableTotal).minus(
    await creditedAmount(tx, orgId, invoice.id),
  );
  const amount = Money.min(left, credit.payableTotal);
  await createDocumentLinks(tx, {
    orgId,
    fromDocumentId: creditId,
    links: [
      {
        toDocumentId: invoice.id,
        type: "credits",
        amount: amount.gt(0) ? amount.toFixed(2) : null,
      },
    ],
  });
}
