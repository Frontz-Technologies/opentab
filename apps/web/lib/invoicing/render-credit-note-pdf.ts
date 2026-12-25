import { db } from "@/lib/db";
import {
  creditNotes,
  creditNoteItems,
  invoices,
  organisations,
} from "@opentab/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { generatePdfFromHtml } from "./pdf";
import {
  renderCreditNoteDataHtml,
  renderCreditNotePdfHtml,
} from "@/components/invoicing/credit-note-pdf-template";
import { getCountryProvider } from "@/lib/country";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { inOrg } from "@/lib/tenancy";
import type { Kind } from "@/lib/books";
import { collectPdfFooterBlocks } from "./pdf-footer-blocks";
import { salePdfData } from "./sale-pdf-data";
import type { RenderedPdf } from "./render-invoice-pdf";
import { isExternalCreditNote } from "./assert-credit-note-not-external";

/**
 * Renders a credit-note PDF. Returns null when the credit note does not
 * exist in the org, or was issued in another system. Throws when rendering fails.
 */
export async function renderCreditNotePdf(
  orgId: string,
  id: string,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<RenderedPdf | null> {
  if (documentKinds.includes("credit_note")) {
    return renderFromDocument(orgId, id);
  }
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

  // Scope the parent-invoice lookup by orgId: creditNote.invoiceId is not
  // validated as same-org on create/update, so a foreign invoiceId would leak
  // another org's invoice number into the PDF.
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

/** The PDF of a credit note in `document`: the data and the footer are read in one scope, the PDF is made outside it. */
async function renderFromDocument(
  orgId: string,
  id: string,
): Promise<RenderedPdf | null> {
  const read = await inOrg({ orgId }, async (tx) => {
    const data = await salePdfData(tx, orgId, id, "credit_note");
    if (!data) return null;
    const [org] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const footer = await collectPdfFooterBlocks(
      { id, invoiceNumber: data.number },
      getCountryProvider(org.countryCode),
      { db: tx, orgId },
    );
    return { data, org, footer };
  });
  if (!read) return null;
  const { data, org, footer } = read;
  const html = renderCreditNoteDataHtml({ data, org, footer });
  return {
    pdf: await generatePdfFromHtml(html),
    filename: `${data.number ?? `draft-cn-${data.id.slice(0, 8)}`}.pdf`,
    meta: { itemCount: data.lines.length, htmlBytes: html.length },
  };
}
