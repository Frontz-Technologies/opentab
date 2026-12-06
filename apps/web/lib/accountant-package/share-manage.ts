import { hashPassword } from "better-auth/crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { accountantPackages as t } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { dbNow, dbNowPlusSeconds } from "./share-clock";
import { recordShareEvent, SHARE_EVENT } from "./share-audit";
import {
  generateSharePassword,
  generateShareToken,
  hashShareToken,
} from "./share-secrets";

export const SHARE_EXPIRY_DAYS = [1, 7, 14, 30] as const;
export const DEFAULT_EXPIRY_DAYS = 7;
export const MIN_DOWNLOADS = 1;
export const MAX_DOWNLOADS = 20;
export const DEFAULT_DOWNLOADS = 5;

export interface CreatedShare {
  /** Shown to the owner once. Only its hash is stored. */
  token: string;
  /** Shown to the owner once. Only its scrypt hash is stored. */
  password: string;
  expiresAt: Date;
}

/**
 * Creates the share link of a ready package, or replaces an existing one:
 * a new token and password, the download count, the lock and the revoke
 * mark cleared, a new expiry. The old link and its cookies stop at once
 * because the token hash changes. The expiry never passes the package's own.
 * Returns null when the package is not this org's, not ready or expired.
 */
export async function createShare(input: {
  orgId: string;
  userId: string;
  packageId: string;
  expiryDays: number;
  maxDownloads: number;
}): Promise<CreatedShare | null> {
  const token = generateShareToken();
  const password = generateSharePassword();
  const passwordHash = await hashPassword(password);

  const [row] = await db
    .update(t)
    .set({
      shareTokenHash: hashShareToken(token),
      sharePasswordHash: passwordHash,
      shareMaxDownloads: input.maxDownloads,
      shareExpiresAt: sql`LEAST(${dbNowPlusSeconds(input.expiryDays * 86_400)}, ${t.expiresAt})`,
      shareRevokedAt: null,
      shareAccessCount: 0,
      shareFailedAttempts: 0,
      shareLockedUntil: null,
    })
    .where(
      and(
        eq(t.id, input.packageId),
        eq(t.orgId, input.orgId),
        eq(t.status, "ready"),
        sql`(${t.expiresAt} IS NULL OR ${t.expiresAt} > ${dbNow})`,
      ),
    )
    .returning({ expiresAt: t.shareExpiresAt });
  if (!row?.expiresAt) return null;

  await recordShareEvent({
    orgId: input.orgId,
    packageId: input.packageId,
    userId: input.userId,
    type: SHARE_EVENT.CREATED,
    payload: {
      expiresAt: row.expiresAt.toISOString(),
      maxDownloads: input.maxDownloads,
    },
  });
  return { token, password, expiresAt: row.expiresAt };
}

/** Stops the link at once. False when this org's package has no live share. */
export async function revokeShare(input: {
  orgId: string;
  userId: string;
  packageId: string;
}): Promise<boolean> {
  const [row] = await db
    .update(t)
    .set({ shareRevokedAt: sql`${dbNow}` })
    .where(
      and(
        eq(t.id, input.packageId),
        eq(t.orgId, input.orgId),
        sql`${t.shareTokenHash} IS NOT NULL`,
        isNull(t.shareRevokedAt),
      ),
    )
    .returning({ id: t.id });
  if (!row) return false;

  await recordShareEvent({
    orgId: input.orgId,
    packageId: input.packageId,
    userId: input.userId,
    type: SHARE_EVENT.REVOKED,
  });
  return true;
}

/**
 * Checks that `token` is the current link of this org's package, for actions
 * that act on a link the owner holds (sending it by email).
 */
export async function shareMatchesToken(input: {
  orgId: string;
  packageId: string;
  token: string;
}): Promise<{ period: string; expiresAt: Date } | null> {
  const [row] = await db
    .select({ period: t.period, expiresAt: t.shareExpiresAt })
    .from(t)
    .where(
      and(
        eq(t.id, input.packageId),
        eq(t.orgId, input.orgId),
        eq(t.shareTokenHash, hashShareToken(input.token)),
        isNull(t.shareRevokedAt),
        sql`${t.shareExpiresAt} > ${dbNow}`,
      ),
    );
  if (!row?.expiresAt) return null;
  return { period: row.period, expiresAt: row.expiresAt };
}

/**
 * The live share links of a month: package id to the link's end (ISO).
 * Live means not revoked and not expired by the database clock. The page
 * uses it only to label rows; every access check runs in the database.
 */
export async function listLiveShares(
  orgId: string,
  period: string,
): Promise<Record<string, string>> {
  const rows = await db
    .select({ id: t.id, expiresAt: t.shareExpiresAt })
    .from(t)
    .where(
      and(
        eq(t.orgId, orgId),
        eq(t.period, period),
        sql`${t.shareTokenHash} IS NOT NULL`,
        isNull(t.shareRevokedAt),
        sql`${t.shareExpiresAt} > ${dbNow}`,
      ),
    );
  const live: Record<string, string> = {};
  for (const row of rows) {
    if (row.expiresAt) live[row.id] = row.expiresAt.toISOString();
  }
  return live;
}
