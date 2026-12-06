import {
  attemptUnlock,
  getShareBaseUrl,
  hashShareToken,
  isWellFormedToken,
  SHARE_COOKIE_NAME,
  SHARE_COOKIE_TTL_SECONDS,
  signShareCookie,
} from "@/lib/accountant-package";
import { redirectTo } from "../_responses";

// A password form is a few dozen bytes; anything bigger is not from the form.
const MAX_BODY_BYTES = 2048;

function isSecure(request: Request): boolean {
  const base = getShareBaseUrl();
  if (base) return base.startsWith("https:");
  return (
    request.headers.get("x-forwarded-proto") === "https" ||
    new URL(request.url).protocol === "https:"
  );
}

async function readPassword(request: Request): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isFinite(length) || length > MAX_BODY_BYTES) return null;
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return null;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return null;
    const value = new URLSearchParams(text).get("password");
    return value === null ? null : value.trim();
  } catch {
    return null;
  }
}

/**
 * The password form posts here. A plain route handler, not a server action:
 * the page sends no referrer, so the browser's Origin is `null`, which a
 * server action would refuse. Every outcome is a 303 back to the page. Wrong
 * password, unknown link and locked link are the same redirect.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  if (!isWellFormedToken(token)) {
    return new Response(null, { status: 404 });
  }
  const page = `/share/package/${token}`;

  const password = await readPassword(request);
  if (password === null || password === "") {
    return redirectTo(`${page}?error=1`);
  }

  const outcome = await attemptUnlock(token, password);
  if (outcome.kind === "failed") return redirectTo(`${page}?error=1`);
  if (outcome.kind === "gone") return redirectTo(`${page}?gone=1`);

  const value = signShareCookie({
    tokenHash: hashShareToken(token),
    ttlMs: SHARE_COOKIE_TTL_SECONDS * 1000,
  });
  const cookie = [
    `${SHARE_COOKIE_NAME}=${value}`,
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${SHARE_COOKIE_TTL_SECONDS}`,
    `Path=${page}`,
    ...(isSecure(request) ? ["Secure"] : []),
  ].join("; ");
  return redirectTo(page, cookie);
}
