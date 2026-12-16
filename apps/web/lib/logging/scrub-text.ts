import { scrubSharePath } from "../share-paths";
import { RECEIPT_FILE_EXTENSIONS } from "../expenses/file-checks";

/**
 * Scrubs free text before it leaves the process: share tokens, URLs (kept as
 * origin only), emails, IBANs, long digit runs, file names and token-like
 * runs become placeholders, then the result is truncated to `max` characters.
 * Only the first line is kept, without a `params:` tail.
 */
// Accepted receipt types, plus other file kinds that show up in messages.
const EXT = [
  ...new Set([
    ...RECEIPT_FILE_EXTENSIONS,
    "jpeg",
    "heic",
    "gif",
    "xml",
    "csv",
    "zip",
  ]),
].join("|");
const FILE_RE = new RegExp(`[^\\s]+\\.(?:${EXT})\\b`, "gi");
// A quoted path or file name, spaces included, goes whole.
const QUOTED_RE = new RegExp(
  `(["'])(?:(?:[A-Za-z]:)?[\\\\/.~][^"'\\n]{0,200}|[^"'\\n]{1,200}\\.(?:${EXT}))\\1`,
  "gi",
);

export function scrubText(input: string, max = 200): string {
  // Bound the work first: nothing past the output size can matter. A cut
  // input loses its last partial word, so no secret is left half-matched.
  let out = input.slice(0, max * 4);
  if (input.length > out.length) {
    let end = out.length;
    while (end > 0 && !/\s/.test(out[end - 1])) end--;
    out = out.slice(0, end);
  }
  // First line only, and no `params:` tail (bound query values).
  out = out.split(/\r?\n/, 1)[0];
  out = out.replace(/\bparams:.*$/i, "").trimEnd();
  // Share paths go first so the URL rule never sees the secret segment.
  out = scrubSharePath(out);
  out = out.replace(QUOTED_RE, "[file]");
  out = out.replace(/https?:\/\/[^\s]+/g, (m) => {
    const trail = m.match(/[.,;:)]+$/)?.[0] ?? "";
    if (trail) m = m.slice(0, -trail.length);
    try {
      return new URL(m).origin + trail;
    } catch {
      return "[url]" + trail;
    }
  });
  out = out.replace(
    /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu,
    "[email]",
  );
  out = out.replace(
    /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g,
    "[iban]",
  );
  out = out.replace(/\d(?:[ -]?\d){5,}/g, "[number]");
  // File names before token runs, so a long name still becomes [file].
  out = out.replace(FILE_RE, "[file]");
  out = out.replace(/[A-Za-z0-9+/=_-]{24,}/g, "[token]");
  return out.length > max ? out.slice(0, max - 1) + "…" : out;
}
