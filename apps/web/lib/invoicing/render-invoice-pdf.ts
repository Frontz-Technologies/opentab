import { db } from "@/lib/db";
import { invoices, invoiceItems, organisations } from "@opentab/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { isExternalInvoice } from "./assert-not-external";
import { generatePdfFromHtml } from "./pdf";
import { collectPdfFooterBlocks } from "./pdf-footer-blocks";
import {
  renderInvoiceDataHtml,
  renderInvoicePdfHtml,
} from "@/components/invoicing/invoice-pdf-template";
import { getCountryProvider } from "@/lib/country";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { inOrg } from "@/lib/tenancy";
import type { Kind } from "@/lib/books";
import { salePdfData } from "./sale-pdf-data";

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
 * Returns null when the invoice is missing from the org or is an external
 * read-only copy; throws when rendering fails.
 */
export async function renderInvoicePdf(
  orgId: string,
  id: string,
  documentKinds: readonly Kind[] = DOCUMENT_READ_KINDS,
): Promise<RenderedPdf | null> {
  if (documentKinds.includes("invoice")) {
    const read = await readSalePdf(orgId, id, "invoice");
    if (!read) return null;
    const { data, org, provider, footer } = read;
    const html = renderInvoiceDataHtml({ data, org, footer });
    return {
      pdf: await generatePdfFromHtml(html),
      filename: `${data.number ?? `draft-${data.id.slice(0, 8)}`}.pdf`,
      meta: {
        itemCount: data.lines.length,
        footerBlockCount: footer.length,
        htmlBytes: html.length,
        countryCode: provider.code,
      },
    };
  }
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

/** The data and the footer of a sale PDF, read in one scope; the PDF is made outside it. Null when there is nothing to print. */
export async function readSalePdf(
  orgId: string,
  id: string,
  kind: Extract<Kind, "invoice" | "credit_note">,
) {
  return await inOrg({ orgId }, async (tx) => {
    const data = await salePdfData(tx, orgId, id, kind);
    if (!data) return null;
    const [org] = await tx
      .select()
      .from(organisations)
      .where(eq(organisations.id, orgId));
    const provider = getCountryProvider(org.countryCode);
    const footer = await collectPdfFooterBlocks(
      { id, invoiceNumber: data.number },
      provider,
      { db: tx, orgId },
    );
    return { data, org, provider, footer };
  });
}
