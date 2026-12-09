import { verifyPassword } from "better-auth/crypto";
import {
  claimAttempt,
  MAX_FAILED_ATTEMPTS,
  resetAttempts,
} from "./share-attempts";
import { recordShareEvent, SHARE_EVENT } from "./share-audit";
import { hashShareToken, isWellFormedToken } from "./share-secrets";

// A person never types more than the 19 characters of a password; the cut
// keeps a huge posted value from costing time in the hash.
const MAX_PASSWORD_LENGTH = 64;

/**
 * - `failed`: unknown link, wrong password or locked link. All look the same.
 * - `gone`: right password, but the link is expired, revoked or used up.
 * - `unlocked`: right password on an active link.
 */
export type UnlockOutcome =
  | { kind: "failed" }
  | { kind: "gone" }
  | { kind: "unlocked"; tokenHash: string };

/**
 * Checks a posted password against the link in the URL. A malformed or
 * unknown token costs no password check, and a locked link refuses even the
 * right password. At most five checks run per link per lock, however many
 * requests arrive at once (see `claimAttempt`).
 */
export async function attemptUnlock(
  token: string,
  password: string,
): Promise<UnlockOutcome> {
  if (!isWellFormedToken(token)) return { kind: "failed" };
  const tokenHash = hashShareToken(token);

  const claim = await claimAttempt(tokenHash);
  if (!claim) return { kind: "failed" };

  const ok = await verifyPassword({
    hash: claim.passwordHash,
    // The alphabet has no lower case, so a hand-typed password still matches.
    password: password.trim().slice(0, MAX_PASSWORD_LENGTH).toUpperCase(),
  });

  if (!ok) {
    if (claim.attempts === MAX_FAILED_ATTEMPTS) {
      await recordShareEvent({
        orgId: claim.orgId,
        packageId: claim.id,
        userId: null,
        type: SHARE_EVENT.LOCKED,
      });
    }
    return { kind: "failed" };
  }

  await resetAttempts(tokenHash);
  if (!claim.active) return { kind: "gone" };

  await recordShareEvent({
    orgId: claim.orgId,
    packageId: claim.id,
    userId: null,
    type: SHARE_EVENT.OPENED,
  });
  return { kind: "unlocked", tokenHash };
}
