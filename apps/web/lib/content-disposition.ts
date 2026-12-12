import contentDisposition from "content-disposition";

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * `Content-Disposition: attachment` header value for a download name. A name
 * with anything but printable ASCII (Greek or accented numbers, control
 * characters) gets a `?` filled ASCII `filename=` fallback plus an RFC 5987
 * `filename*=UTF-8''...` value, so the header is always valid and cannot be
 * broken out of. Path separators become `-`: the library would otherwise keep
 * only the text after the last one, and document numbers may contain `/`.
 */
export function attachmentDisposition(filename: string): string {
  const name = filename.replace(/[\\/]/g, "-");
  if (PRINTABLE_ASCII.test(name)) return contentDisposition(name);
  return contentDisposition(name, {
    fallback: name.replace(/[^\x20-\x7e]/g, "?"),
  });
}
