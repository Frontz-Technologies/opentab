import { and, eq } from "drizzle-orm";
import { documentLinks } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createDocumentLinks,
  creditedAmount,
  lockDocuments,
  Money,
} from "@/lib/books";
import { SaleRefused } from "./refusal";

/**
 * The link amount is computed here: books stores none over the cap, which
 * leaves the invoice looking uncredited.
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

/**
 * Links an external issued credit note that has no link yet, once its row names
 * an invoice; else changes nothing.
 */
export async function linkMissing(
  tx: Db,
  input: {
    orgId: string;
    creditId: string;
    creditIssuer: string;
    creditStatus: string;
    invoiceId: string | undefined;
    invoiceNumber: string;
  },
): Promise<void> {
  const { orgId, creditId, creditIssuer, creditStatus } = input;
  if (creditIssuer !== "external" || creditStatus !== "issued") return;
  const linked = await tx
    .select({ id: documentLinks.id })
    .from(documentLinks)
    .where(
      and(
        eq(documentLinks.orgId, orgId),
        eq(documentLinks.fromDocumentId, creditId),
        eq(documentLinks.type, "credits"),
      ),
    );
  if (linked.length > 0) return;
  await linkCredit(tx, input);
}
