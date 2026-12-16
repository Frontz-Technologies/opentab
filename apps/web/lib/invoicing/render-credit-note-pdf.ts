import { db } from "@/lib/db";
import {
  creditNotes,
  creditNoteItems,
  invoices,
  organisations,
} from "@opentab/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { generatePdfFromHtml } from "./pdf";
import { renderCreditNotePdfHtml } from "@/components/invoicing/credit-note-pdf-template";
import type { RenderedPdf } from "./render-invoice-pdf";
import { isExternalCreditNote } from "./assert-credit-note-not-external";

/**
 * Renders a credit-note PDF. Returns null when the credit note does not
 * exist in the org, or was issued in another system. Throws when rendering fails.
 */
export async function renderCreditNotePdf(
  orgId: string,
  id: string,
): Promise<RenderedPdf | null> {
  const [[creditNote], items, [org]] = await Promise.all([
    db
      .select()
      .from(creditNotes)
      .where(and(eq(creditNotes.id, id), eq(creditNotes.orgId, orgId))),
    db
      .select()
      .from(creditNoteItems)
      .where(eq(creditNoteItems.creditNoteId, id))
      .orderBy(asc(creditNoteItems.sortOrder)),
    db.select().from(organisations).where(eq(organisations.id, orgId)),
  ]);

  if (!creditNote) return null;
  // A PDF in this app's layout would look like a second legal document for
  // something issued elsewhere.
  if (isExternalCreditNote(creditNote)) return null;

  // Scope the parent-invoice lookup by orgId. creditNote.invoiceId
  // is a foreign-key field that the create/update flow does not
  // validate as same-org (the schema accepts any UUID). Without the
  // orgId clause, an attacker who set creditNote.invoiceId to
  // another org's invoice would have that org's invoice number
  // embedded in the rendered PDF.
  let invoiceNumber: string | null = null;
  if (creditNote.invoiceId) {
    const [inv] = await db
      .select({ invoiceNumber: invoices.invoiceNumber })
      .from(invoices)
      .where(
        and(eq(invoices.id, creditNote.invoiceId), eq(invoices.orgId, orgId)),
      );
    invoiceNumber = inv?.invoiceNumber ?? null;
  }

  const html = renderCreditNotePdfHtml({
    creditNote,
    items,
    org,
    invoiceNumber,
  });
  const pdf = await generatePdfFromHtml(html);

  return {
    pdf,
    filename: `${creditNote.creditNoteNumber ?? `draft-cn-${creditNote.id.slice(0, 8)}`}.pdf`,
    meta: {
      itemCount: items.length,
      htmlBytes: html.length,
    },
  };
}
