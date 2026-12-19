import { createHmac, hkdfSync } from "node:crypto";

/**
 * Keyed hash of a parsed input. A plain sha256 of a credential input could be
 * guessed offline, so the key is derived from the server secret.
 */
export function hashInput(
  input: unknown,
  secret: string | undefined = process.env.BETTER_AUTH_SECRET,
): string {
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required to hash capability input");
  }
  const key = Buffer.from(
    hkdfSync("sha256", secret, "", "opentab:capability-input", 32),
  );
  return createHmac("sha256", key)
    .update(JSON.stringify(input) ?? "null")
    .digest("hex");
}
