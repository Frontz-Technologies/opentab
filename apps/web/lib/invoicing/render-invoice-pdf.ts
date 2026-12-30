import { organisations } from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { generatePdfFromHtml } from "./pdf";
import { collectPdfFooterBlocks } from "./pdf-footer-blocks";
import { renderInvoiceDataHtml } from "@/components/invoicing/invoice-pdf-template";
import { getCountryProvider } from "@/lib/country";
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
 * Returns null when there is nothing to print: the invoice is missing from the
 * org or was issued in another system. Throws when rendering fails.
 */
export async function renderInvoicePdf(
  orgId: string,
  id: string,
): Promise<RenderedPdf | null> {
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
