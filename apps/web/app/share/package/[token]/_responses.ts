import {
  getShareTranslator,
  pickShareLocale,
} from "@/lib/accountant-package/share-i18n";

/** Escapes text for an HTML body or a double-quoted attribute. */
function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A plain redirect (303) to a path on this site. A relative Location never
 * depends on the Host header. `path` is built only from a validated token.
 */
export function redirectTo(path: string, cookie?: string): Response {
  const headers = new Headers({ Location: path });
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/**
 * A small translated HTML page for a download that can not start: no
 * access (401) or a link that stopped working (410). Never JSON, and no
 * script or style, because the share CSP allows neither. `backPath` is a
 * validated share page path.
 */
export async function messagePage(
  request: Request,
  status: 401 | 410,
  backPath: string | null,
): Promise<Response> {
  const locale = pickShareLocale(request.headers.get("accept-language"));
  const t = await getShareTranslator(locale);
  const title = t(status === 401 ? "accessEndedTitle" : "goneTitle");
  const text = t(status === 401 ? "accessEndedText" : "gone");
  const back =
    backPath && status === 401
      ? `<p><a href="${esc(backPath)}">${esc(t("backToPassword"))}</a></p>`
      : "";
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title></head><body><main><h1>${esc(title)}</h1><p>${esc(text)}</p>${back}</main></body></html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
