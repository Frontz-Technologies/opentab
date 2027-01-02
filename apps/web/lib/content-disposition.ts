import contentDisposition from "content-disposition";

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * Non-ASCII and control characters cannot break out of the header. "/" becomes
 * "-" as the library keeps only the text after the last one.
 */
export function attachmentDisposition(filename: string): string {
  const name = filename.replace(/[\\/]/g, "-");
  if (PRINTABLE_ASCII.test(name)) return contentDisposition(name);
  return contentDisposition(name, {
    fallback: name.replace(/[^\x20-\x7e]/g, "?"),
  });
}
