// Pure checks for storage keys. A key is the path of an object inside the
// uploads folder or the S3 bucket, always starting with the org id. Keys that
// come from the browser (form fields, URL segments, job payloads) must pass
// these checks before they reach a backend.

const MAX_KEY_LENGTH = 512;
const SAFE_PART = /^[A-Za-z0-9._-]+$/;

function isSafePart(part: string): boolean {
  return part !== "." && part !== ".." && SAFE_PART.test(part);
}

/**
 * Splits a key into its parts when it is a well-formed key of `orgId`.
 * Returns null otherwise. A well-formed key has the org id as first part, at
 * least one more part, and no empty, `.` or `..` part. Each part uses only
 * letters, digits, `.`, `_` and `-`.
 */
function partsOfOrgKey(orgId: string, key: unknown): string[] | null {
  if (typeof key !== "string" || key.length > MAX_KEY_LENGTH) return null;
  if (typeof orgId !== "string" || !isSafePart(orgId)) return null;
  const parts = key.split("/");
  if (parts.length < 2 || parts[0] !== orgId) return null;
  return parts.every(isSafePart) ? parts : null;
}

/** True when `key` is a well-formed storage key inside the org's folder. */
export function isOrgStorageKey(orgId: string, key: unknown): key is string {
  return partsOfOrgKey(orgId, key) !== null;
}

/**
 * True when `key` is a direct child of the org's expense or import temp
 * folder: `<orgId>/expenses/tmp/<file>` or `<orgId>/imports/tmp/<file>`.
 */
export function isOrgTempKey(orgId: string, key: unknown): key is string {
  const parts = partsOfOrgKey(orgId, key);
  if (!parts || parts.length !== 4) return false;
  return (
    (parts[1] === "expenses" || parts[1] === "imports") && parts[2] === "tmp"
  );
}

/**
 * File extension for a stored key, taken from a client file name or key.
 * Lowercase letters and digits, 1 to 10 characters, otherwise `bin`.
 */
export function safeExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return "bin";
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : "bin";
}
