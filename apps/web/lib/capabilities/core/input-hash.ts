import { createHmac, hkdfSync } from "node:crypto";

/**
 * The input as JSON with sorted keys, so field order never changes the hash.
 * A value JSON cannot hold (Map, Set, function, bigint, symbol, NaN, Infinity) is refused, not hashed
 * as an empty object.
 */
function canonical(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    const bad =
      typeof value === "function" ||
      typeof value === "bigint" ||
      typeof value === "symbol" ||
      (typeof value === "number" && !Number.isFinite(value));
    if (bad) {
      throw new Error("Capability input cannot be written as JSON");
    }
    return value;
  }
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonical((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) return value.map(canonical);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error("Capability input cannot be written as JSON");
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => [k, canonical(v)]),
  );
}

/**
 * Keyed hash of a parsed input. A plain sha256 of a credential input could be
 * guessed offline, so a key is derived from the secret web and worker share.
 */
export function hashInput(
  input: unknown,
  secret: string | undefined = process.env.ENCRYPTION_KEY,
): string {
  if (!secret) {
    throw new Error("ENCRYPTION_KEY is required to hash capability input");
  }
  const key = Buffer.from(
    hkdfSync("sha256", secret, "", "opentab:capability-input", 32),
  );
  return createHmac("sha256", key)
    .update(JSON.stringify(canonical(input)) ?? "null")
    .digest("hex");
}
