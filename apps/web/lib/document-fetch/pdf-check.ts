export const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MIN_PDF_BYTES = 200;
const EOF_WINDOW = 2048;

/**
 * Trust bytes, not filename, link, or Content-Type: %PDF- prefix, size bounds,
 * and %%EOF near the end. Never opened or parsed here.
 */
export function looksLikePdf(buf: Buffer): boolean {
  if (buf.length < MIN_PDF_BYTES || buf.length > MAX_PDF_BYTES) return false;
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  return buf.subarray(-EOF_WINDOW).includes("%%EOF", 0, "latin1");
}

/** True when the answer is a web page, by its type or by how its body starts. */
export function looksLikeHtml(
  buf: Buffer,
  contentType: string | undefined,
): boolean {
  if (/^\s*(text\/html|application\/xhtml)/i.test(contentType ?? "")) {
    return true;
  }
  const head = buf.subarray(0, 512).toString("latin1").trimStart();
  return /^(﻿|\xef\xbb\xbf)?\s*(<!doctype\s+html|<html)/i.test(head);
}
