import { db } from "@/lib/db";
import { invoices, invoiceItems, organisations } from "@opentab/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { isExternalInvoice } from "./assert-not-external";
import { generatePdfFromHtml } from "./pdf";
import { collectPdfFooterBlocks } from "./pdf-footer-blocks";
import { renderInvoicePdfHtml } from "@/components/invoicing/invoice-pdf-template";
import { getCountryProvider } from "@/lib/country";

/** Result shared by the invoice and credit-note renderers. */
export interface RenderedPdf {
  pdf: Buffer;
  filename: string;
  meta: {
    itemCount: number;
    footerBlockCount?: number;
    htmlBytes: number;
    countryCode?: string;
  };
}

/**
 * Renders an invoice PDF. Returns null when the invoice does not exist in
 * the org, or is external (a read-only copy of a document issued elsewhere).
 * Throws when rendering fails.
 */
export async function renderInvoicePdf(
  orgId: string,
  id: string,
): Promise<RenderedPdf | null> {
  const [[invoice], items, [org]] = await Promise.all([
    db
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId))),
    db
      .select()
      .from(invoiceItems)
      .where(eq(invoiceItems.invoiceId, id))
      .orderBy(asc(invoiceItems.sortOrder)),
    db.select().from(organisations).where(eq(organisations.id, orgId)),
  ]);

  if (!invoice) return null;
  // A PDF in this app's layout would look like a second legal document for
  // something issued elsewhere.
  if (isExternalInvoice(invoice)) return null;

  const provider = getCountryProvider(org.countryCode);
  const pdfBlocks = { footer: await collectPdfFooterBlocks(invoice, provider) };

  const html = renderInvoicePdfHtml({ invoice, items, org, pdfBlocks });
  const pdf = await generatePdfFromHtml(html);

  return {
    pdf,
    filename: `${invoice.invoiceNumber ?? `draft-${invoice.id.slice(0, 8)}`}.pdf`,
    meta: {
      itemCount: items.length,
      footerBlockCount: pdfBlocks.footer.length,
      htmlBytes: html.length,
      countryCode: provider.code,
    },
  };
}
