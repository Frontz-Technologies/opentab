import contentDisposition from "content-disposition";

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * `Content-Disposition: attachment` value for a download name. Anything but
 * printable ASCII (incl. control chars) gets a ?-filled ASCII filename= plus RFC
 * 5987 filename*, so the header stays valid and cannot be broken out of. Path
 * separators become -: the library keeps only text after the last one, and
 * document numbers may contain /.
 */
export function attachmentDisposition(filename: string): string {
  const name = filename.replace(/[\\/]/g, "-");
  if (PRINTABLE_ASCII.test(name)) return contentDisposition(name);
  return contentDisposition(name, {
    fallback: name.replace(/[^\x20-\x7e]/g, "?"),
  });
}
