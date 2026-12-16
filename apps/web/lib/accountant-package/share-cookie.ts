import { createHmac } from "node:crypto";
import { constantTimeEqual } from "better-auth/crypto";

/** The cookie that proves the right password was typed, for a short while. */
export const SHARE_COOKIE_NAME = "ap_share";
export const SHARE_COOKIE_TTL_SECONDS = 300;

const COOKIE_PURPOSE = "opentab:accountant-share-cookie";

function signingKey(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required to sign share cookies");
  }
  return createHmac("sha256", secret).update(COOKIE_PURPOSE).digest("hex");
}

function sign(payload: string): string {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

/**
 * `base64url(json{h, exp}).signature`. `h` is the token hash, so the cookie
 * only works on the link it was issued for, and ends when that link is
 * regenerated (new token, new hash). `exp` is checked against this process's
 * clock: the cookie is not stored anywhere in the database.
 */
export function signShareCookie(
  { tokenHash, ttlMs }: { tokenHash: string; ttlMs: number },
  now: number = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({ h: tokenHash, exp: now + ttlMs }),
  ).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** False for anything wrong: shape, signature, expiry, or another link. */
export function verifyShareCookie(
  value: string | undefined,
  urlTokenHash: string,
  now: number = Date.now(),
): boolean {
  if (!value) return false;
  const parts = value.split(".");
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!constantTimeEqual(signature, sign(payload))) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null) return false;
  const { h, exp } = parsed as { h?: unknown; exp?: unknown };
  if (typeof h !== "string" || typeof exp !== "number") return false;
  if (exp <= now) return false;
  return constantTimeEqual(h, urlTokenHash);
}
