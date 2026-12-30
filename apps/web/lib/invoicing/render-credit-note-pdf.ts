import { generatePdfFromHtml } from "./pdf";
import { renderCreditNoteDataHtml } from "@/components/invoicing/credit-note-pdf-template";
import { readSalePdf, type RenderedPdf } from "./render-invoice-pdf";

/**
 * Renders a credit-note PDF. Returns null when the credit note does not
 * exist in the org, or was issued in another system. Throws when rendering fails.
 */
export async function renderCreditNotePdf(
  orgId: string,
  id: string,
): Promise<RenderedPdf | null> {
  const read = await readSalePdf(orgId, id, "credit_note");
  if (!read) return null;
  const { data, org, footer } = read;
  const html = renderCreditNoteDataHtml({ data, org, footer });
  return {
    pdf: await generatePdfFromHtml(html),
    filename: `${data.number ?? `draft-cn-${data.id.slice(0, 8)}`}.pdf`,
    meta: { itemCount: data.lines.length, htmlBytes: html.length },
  };
}
