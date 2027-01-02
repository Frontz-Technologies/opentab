/**
 * Fetches the PDF behind a provider's link. The link is hostile input: guarded
 * client, no credential, real PDF bytes only. Never issues or submits.
 *
 * @example
 *   import { fetchPdf } from "@/lib/document-fetch";
 *
 *   const out = await fetchPdf(link);
 *   if (out.kind === "pdf") store(out.bytes);
 */
export { fetchPdf, PROVIDER_REQUEST_HEADERS } from "./fetch-pdf";
export { checkPdfUrl } from "./url-policy";
export { looksLikePdf, looksLikeHtml } from "./pdf-check";
export { runDocumentFetchSweep } from "./sweep";
export type { SweepResult } from "./sweep";
export { getPdfCoverage } from "./coverage";
export type { PdfCoverage } from "./coverage";
export { fetchDocumentPdf } from "./fetch-document";
export type { AttachSource } from "./fetch-document";
export { classifyOutcome } from "./outcome";
export { findPdfLink } from "./html-links";

export { getPdfStateForExpense, retryPdfFetch } from "./states";
