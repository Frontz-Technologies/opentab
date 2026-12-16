import { scrubSharePath } from "../share-paths";
import { RECEIPT_FILE_EXTENSIONS } from "../receipt-limits";

/**
 * Scrubs free text before it leaves the process: share tokens, URLs (kept as
 * origin only), emails, IBANs, long digit runs, file names and token-like
 * runs become placeholders, then the result is truncated to `max` characters.
 * Only the first line is kept, without a `params:` tail.
 */
// Accepted receipt types, plus other file kinds that show up in messages.
const EXT = [
  ...RECEIPT_FILE_EXTENSIONS,
  ...["jpeg", "heic", "gif", "xml", "csv", "zip"],
].join("|");
const FILE_RE = new RegExp(`[^\\s]+\\.(?:${EXT})\\b`, "gi");
// A quoted path or file name, spaces included, goes whole.
const QUOTED_RE = new RegExp(
  `(["'])(?:(?:[A-Za-z]:)?[\\\\/.~][^"'\\n]{0,200}|[^"'\\n]{1,200}\\.(?:${EXT}))\\1`,
  "gi",
);

const HOST_RE = /^[A-Za-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-f:]+\](?::\d{1,5})?$/i;
const H = "[0-9a-f]{1,4}";
// Full, compressed ("2001:db8::1", "fe80::") and leading-"::" IPv6 forms.
const IPV6_RES = [
  `(?:${H}:){7}${H}`,
  `${H}(?::${H}){0,6}::(?:${H}(?::${H}){0,5})?`,
  `::${H}(?::${H}){0,6}`,
].map((p) => new RegExp(`(?<![\\w:])${p}(?![\\w:])`, "gi"));

/**
 * URLs of any scheme keep scheme, host and port only (no user info, path,
 * query or fragment); IPv4 and IPv6 addresses become `[ip]`.
 */
function reduceUrlsAndIps(text: string): string {
  let out = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, (match) => {
    const trail = match.match(/[.,;:)]+$/)?.[0] ?? "";
    const body = trail ? match.slice(0, -trail.length) : match;
    const sep = body.indexOf("://");
    // Cut at the LAST "@" first: a password may hold "/", "?" or "#".
    const rest = body.slice(sep + 3);
    const afterUser = rest.slice(rest.lastIndexOf("@") + 1);
    const end = afterUser.search(/[/?#]/);
    const host = end === -1 ? afterUser : afterUser.slice(0, end);
    if (!HOST_RE.test(host)) return "[url]" + trail;
    return body.slice(0, sep).toLowerCase() + "://" + host + trail;
  });
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]");
  for (const re of IPV6_RES) out = out.replace(re, "[ip]");
  return out;
}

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
  out = reduceUrlsAndIps(out);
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
