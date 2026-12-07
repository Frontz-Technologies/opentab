/**
 * Document-fetch module — downloads the PDF behind a provider link on a
 * myDATA document. The link was written by another company, so it is hostile
 * input: it goes only through the guarded client (`@/lib/net-safety`), with
 * no credential, and only real PDF bytes are kept.
 *
 * Nothing here issues, numbers, emails or submits an invoice.
 *
 * @example
 *   import { fetchPdf } from "@/lib/document-fetch";
 *
 *   const out = await fetchPdf(link);
 *   if (out.kind === "pdf") store(out.bytes);
 */
export { fetchPdf, PROVIDER_REQUEST_HEADERS } from "./fetch-pdf";
export type { FetchOutcome } from "./fetch-pdf";
export { checkPdfUrl } from "./url-policy";
export type { UrlCheck, UrlBlockReason } from "./url-policy";
export { looksLikePdf, looksLikeHtml, MAX_PDF_BYTES } from "./pdf-check";
export { runDocumentFetchSweep } from "./sweep";
export type { SweepResult } from "./sweep";
export { getPdfCoverage } from "./coverage";
export type { PdfCoverage } from "./coverage";
export { fetchDocumentPdf } from "./fetch-document";
export type { FetchDocumentResult } from "./fetch-document";
export { classifyOutcome } from "./outcome";
export type { PdfDecision } from "./outcome";
export { findPdfLink } from "./html-links";
export type { PageLink } from "./html-links";

export { getPdfStateForExpense, retryPdfFetch } from "./states";
export type { PdfState } from "./states";
