import { Parser } from "htmlparser2";
import { checkPdfUrl } from "./url-policy";

const MAX_HTML_BYTES = 512 * 1024;
const MAX_ANCHORS = 50;

export type PageLink =
  | { kind: "link"; url: string }
  | { kind: "login" }
  | { kind: "ambiguous" }
  | { kind: "none" };

/** The anchors (at most 50) and whether the page asks for a password. Nothing runs and nothing is fetched. */
function scan(html: string): {
  anchors: { href: string; type: string }[];
  password: boolean;
} {
  const anchors: { href: string; type: string }[] = [];
  let password = false;
  const parser = new Parser({
    onopentag(name, attribs) {
      if (name === "a" && attribs.href && anchors.length < MAX_ANCHORS) {
        anchors.push({ href: attribs.href, type: attribs.type ?? "" });
      }
      if (name === "input" && attribs.type?.toLowerCase() === "password") {
        password = true;
      }
    },
  });
  parser.write(html);
  parser.end();
  return { anchors, password };
}

function isPdfAnchor(url: URL, type: string): boolean {
  return (
    type.trim().toLowerCase() === "application/pdf" ||
    url.pathname.toLowerCase().endsWith(".pdf")
  );
}

/**
 * Reads only the first 512 KiB; no page build, no script. A password field
 * means a login page. A candidate is a same-origin https anchor ending `.pdf`
 * or typed `application/pdf`; with several, the one whose address holds the
 * MARK or document number wins, else the page is ambiguous.
 */
export function findPdfLink(
  html: Buffer,
  pageUrl: string,
  hint: { mark: string | null; number: string | null },
): PageLink {
  const { anchors, password } = scan(
    html.subarray(0, MAX_HTML_BYTES).toString("utf8"),
  );
  if (password) return { kind: "login" };

  let page: URL;
  try {
    page = new URL(pageUrl);
  } catch {
    return { kind: "none" };
  }
  const found = new Set<string>();
  for (const a of anchors) {
    let target: URL;
    try {
      target = new URL(a.href, page);
    } catch {
      continue;
    }
    if (target.origin !== page.origin || !isPdfAnchor(target, a.type)) continue;
    const checked = checkPdfUrl(target.href);
    if (checked.ok) found.add(checked.url);
  }

  const candidates = [...found];
  if (candidates.length === 0) return { kind: "none" };
  if (candidates.length === 1) return { kind: "link", url: candidates[0] };

  const needles = [hint.mark, hint.number].filter(
    (v): v is string => Boolean(v) && (v as string).length >= 4,
  );
  const named = candidates.filter((c) =>
    needles.some((n) => c.toLowerCase().includes(n.toLowerCase())),
  );
  return named.length === 1
    ? { kind: "link", url: named[0] }
    : { kind: "ambiguous" };
}
