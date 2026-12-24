import { hashPassword } from "better-auth/crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@opentab/db";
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

/** A new token and password with the password's hash, made before a transaction. */
export interface ShareSecrets {
  token: string;
  password: string;
  passwordHash: string;
}

/** Hashing the password is slow, so a command does it before its transaction. */
export async function newShareSecrets(): Promise<ShareSecrets> {
  const password = generateSharePassword();
  return {
    token: generateShareToken(),
    password,
    passwordHash: await hashPassword(password),
  };
}

export interface CreatedShare {
  /** Shown to the owner once. Only its hash is stored. */
  token: string;
  /** Shown to the owner once. Only its scrypt hash is stored. */
  password: string;
  expiresAt: Date;
}

/**
 * Creates or replaces a ready package's share link: new token and password,
 * cleared download count, lock and revoke mark, expiry capped at the package's
 * own. Returns null if not this org's, not ready or expired. The old link stops
 * at once because the token hash changes. `conn` is the caller's transaction
 * or database; a command passes `secrets` made by `newShareSecrets`.
 */
export async function createShare(
  input: {
    orgId: string;
    userId: string;
    packageId: string;
    expiryDays: number;
    maxDownloads: number;
  },
  conn: Db,
  secrets?: ShareSecrets,
): Promise<CreatedShare | null> {
  const { token, password, passwordHash } =
    secrets ?? (await newShareSecrets());

  const [row] = await conn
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

  await recordShareEvent(
    {
      orgId: input.orgId,
      packageId: input.packageId,
      userId: input.userId,
      type: SHARE_EVENT.CREATED,
      payload: {
        expiresAt: row.expiresAt.toISOString(),
        maxDownloads: input.maxDownloads,
      },
    },
    conn,
  );
  return { token, password, expiresAt: row.expiresAt };
}

/** Stops the link at once. False when this org's package has no live share. */
export async function revokeShare(
  input: { orgId: string; userId: string; packageId: string },
  conn: Db,
): Promise<boolean> {
  const [row] = await conn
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

  await recordShareEvent(
    {
      orgId: input.orgId,
      packageId: input.packageId,
      userId: input.userId,
      type: SHARE_EVENT.REVOKED,
    },
    conn,
  );
  return true;
}

/**
 * Checks that `token` is the current link of this org's package, for actions
 * that act on a link the owner holds (sending it by email).
 */
export async function shareMatchesToken(
  input: { orgId: string; packageId: string; token: string },
  conn: Db,
): Promise<{ period: string; expiresAt: Date } | null> {
  const [row] = await conn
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
 * Live share links of a month: package id to link end (ISO), not revoked or
 * expired by the database clock. Labels only; every access check runs in the
 * database.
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
