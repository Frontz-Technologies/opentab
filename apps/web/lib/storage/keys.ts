// Pure checks for storage keys: paths under uploads/S3, always starting with
// the org id. Browser-supplied keys must pass these before a backend.

const MAX_KEY_LENGTH = 512;
const SAFE_PART = /^[A-Za-z0-9._-]+$/;

function isSafePart(part: string): boolean {
  return !/^\.+$/.test(part) && SAFE_PART.test(part);
}

/**
 * Parts of key when it is orgId's: org id first, one more part, no empty, `.` or
 * `..` part, chars [A-Za-z0-9._-]; else null.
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
