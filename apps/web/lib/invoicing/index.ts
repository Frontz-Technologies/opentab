/**
 * Public surface of the invoicing module's PDF rendering. Form inputs and
 * refusal keys are in `client.ts`; other helpers are still imported by deep
 * path (legacy).
 */
export { renderInvoicePdf } from "./render-invoice-pdf";
export type { RenderedPdf } from "./render-invoice-pdf";
export { renderCreditNotePdf } from "./render-credit-note-pdf";
export { toDocumentLines } from "./sale-lines";
export type { FormLine } from "./sale-lines";
export { saleState, toSaleRow } from "./sale-row";
export type { SaleRow, SaleState } from "./sale-row";
export type { SalePdfData } from "./sale-pdf-data";
