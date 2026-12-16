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

const H = "[0-9a-f]{1,4}";
// Full, compressed ("2001:db8::1", "fe80::") and leading-"::" IPv6 forms.
const IPV6_RES = [
  `(?:${H}:){7}${H}`,
  `${H}(?::${H}){0,6}::(?:${H}(?::${H}){0,5})?`,
  `::${H}(?::${H}){0,6}`,
].map((p) => new RegExp(`(?<![\\w:])${p}(?![\\w:])`, "gi"));

// Plain host names and IPv4 (optional port), or a bracketed IPv6 literal. The
// opaque host of a non-special scheme can hold anything, percent-encoded
// text included, so it is not kept as written.
function safeHost(host: string): boolean {
  return (
    /^[a-z0-9.-]+(:\d+)?$/i.test(host) || /^\[[0-9a-f:.]+\](:\d+)?$/i.test(host)
  );
}

/**
 * URLs of any scheme keep scheme, host and port only (no user info, path,
 * query or fragment); IPv4 and IPv6 addresses become `[ip]`.
 */
function reduceUrlsAndIps(text: string): string {
  let out = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, (match) => {
    const trail = match.match(/[.,;:)]+$/)?.[0] ?? "";
    const body = trail ? match.slice(0, -trail.length) : match;
    // An "@" anywhere (user info, or a query value) drops the whole URL:
    // parsers can disagree on where the host starts. Otherwise the WHATWG
    // parser gives protocol and host.
    if (body.includes("@")) return `[url]${trail}`;
    // An already masked IPv6 host stays as it is, so scrubbing twice agrees.
    const masked = body.match(
      /^([a-z][a-z0-9+.-]*:\/\/)\[ip\](:\d+)?(?:[/?#].*)?$/i,
    );
    if (masked) {
      return `${masked[1].toLowerCase()}[ip]${masked[2] ?? ""}${trail}`;
    }
    try {
      const url = new URL(body);
      const v6 = url.host.match(/^\[[0-9a-f:.]+\](:\d+)?$/i);
      if (v6) return `${url.protocol}//[ip]${v6[1] ?? ""}${trail}`;
      return safeHost(url.host)
        ? `${url.protocol}//${url.host}${trail}`
        : `[url]${trail}`;
    } catch {
      return `[url]${trail}`;
    }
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
  // First line with text (JSON starts with "["), no `params:` tail.
  out = out.split(/\r?\n/).find((l) => /[\p{L}\p{N}]/u.test(l)) ?? "";
  out = out.replace(/\bparams:.*$/i, "").trimEnd();
  // Share paths go first so the URL rule never sees the secret segment.
  out = scrubSharePath(out);
  out = out.replace(QUOTED_RE, "[file]");
  out = reduceUrlsAndIps(out);
  // A path-only URL loses its query and fragment like a full URL does.
  out = out.replace(/(\/[^\s?#]*)[?#]\S*/g, (m, path: string) => {
    return path + (m.match(/[)\]"'.,;:]+$/)?.[0] ?? "");
  });
  out = out.replace(
    /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu,
    "[email]",
  );
  out = out.replace(
    /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g,
    "[iban]",
  );
  // File names before token runs, so a long name still becomes [file].
  out = out.replace(FILE_RE, "[file]");
  // Tokens before digit runs, so a token holding digits goes whole.
  out = out.replace(/[A-Za-z0-9+/=_-]{24,}/g, "[token]");
  out = out.replace(/\d(?:[ -]?\d){5,}/g, "[number]");
  return out.length > max ? out.slice(0, max - 1) + "…" : out;
}
