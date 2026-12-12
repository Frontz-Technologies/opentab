import contentDisposition from "content-disposition";

/**
 * `Content-Disposition: attachment` header value for a download name. Names
 * outside ISO-8859-1 (for example Greek invoice numbers) get an ASCII/Latin-1
 * `filename=` fallback plus an RFC 5987 `filename*=UTF-8''...` value, so the
 * header is always valid and cannot be broken out of.
 */
export function attachmentDisposition(filename: string): string {
  return contentDisposition(filename);
}
