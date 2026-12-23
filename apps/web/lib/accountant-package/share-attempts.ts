import { and, eq, sql } from "drizzle-orm";
import { accountantPackages as t } from "@opentab/db/schema";
import { dbNow, dbNowPlusSeconds } from "./share-clock";
import { inShare } from "./share-scope";
import { shareIsActive } from "./share-state";

export const MAX_FAILED_ATTEMPTS = 5;
const LOCK_SECONDS = 15 * 60;

export interface ClaimedAttempt {
  id: string;
  orgId: string;
  passwordHash: string;
  /** Failed attempts including this one (1 after a finished lock). */
  attempts: number;
  /** Whether the link can open its package right now. */
  active: boolean;
}

/**
 * Counts one attempt atomically; the fifth locks the link for 15 minutes, so
 * parallel requests cannot exceed five checks. Returns null when the token is
 * unknown or the link is locked.
 */
export async function claimAttempt(
  tokenHash: string,
): Promise<ClaimedAttempt | null> {
  const lockEnded = sql`(${t.shareLockedUntil} IS NOT NULL AND ${t.shareLockedUntil} <= ${dbNow})`;
  const notLocked = sql`(${t.shareLockedUntil} IS NULL OR ${t.shareLockedUntil} <= ${dbNow})`;
  const nextCount = sql`(CASE WHEN ${lockEnded} THEN 1 ELSE ${t.shareFailedAttempts} + 1 END)`;

  return inShare(tokenHash, async (db, packageId) => {
    const [row] = await db
      .update(t)
      .set({
        shareFailedAttempts: nextCount,
        shareLockedUntil: sql`(CASE WHEN ${nextCount} >= ${MAX_FAILED_ATTEMPTS} THEN ${dbNowPlusSeconds(LOCK_SECONDS)} ELSE NULL END)`,
      })
      .where(
        and(eq(t.id, packageId), eq(t.shareTokenHash, tokenHash), notLocked),
      )
      .returning({
        id: t.id,
        orgId: t.orgId,
        passwordHash: t.sharePasswordHash,
        attempts: t.shareFailedAttempts,
        active: sql<boolean>`${shareIsActive}`,
      });

    if (!row?.passwordHash) return null;
    return { ...row, passwordHash: row.passwordHash };
  });
}

/** A right password clears the count and any lock the attempt itself set. */
export async function resetAttempts(tokenHash: string): Promise<void> {
  await inShare(tokenHash, async (db, packageId) => {
    await db
      .update(t)
      .set({ shareFailedAttempts: 0, shareLockedUntil: null })
      .where(and(eq(t.id, packageId), eq(t.shareTokenHash, tokenHash)));
    return null;
  });
}
