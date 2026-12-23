import { and, eq, sql } from "drizzle-orm";
import { accountantPackages as t, organisations } from "@opentab/db/schema";
import { inShare } from "./share-scope";
import { shareIsActive } from "./share-state";

export interface ShareView {
  companyName: string;
  period: string;
  entryCount: number | null;
  fileSize: number | null;
  expiresAt: Date;
}

/**
 * Share view shown after the password, only for an active link. Null for
 * unknown, expired, revoked or used-up links.
 */
export async function getShareView(
  tokenHash: string,
): Promise<ShareView | null> {
  return inShare(
    tokenHash,
    async (db, packageId) => {
      const [row] = await db
        .select({
          companyName: organisations.name,
          period: t.period,
          entryCount: t.entryCount,
          fileSize: t.fileSize,
          expiresAt: t.shareExpiresAt,
        })
        .from(t)
        .innerJoin(organisations, eq(organisations.id, t.orgId))
        .where(
          and(
            eq(t.id, packageId),
            eq(t.shareTokenHash, tokenHash),
            shareIsActive,
          ),
        );
      if (!row?.expiresAt) return null;
      return { ...row, expiresAt: row.expiresAt };
    },
    { readOnly: true },
  );
}

export interface ClaimedDownload {
  id: string;
  orgId: string;
  period: string;
  filePath: string;
}

/**
 * Claims one download in a single UPDATE, checked against the database clock.
 * Two parallel requests at the last allowed download get one claim. Null means
 * the link is no longer usable.
 */
export async function claimDownload(
  tokenHash: string,
): Promise<ClaimedDownload | null> {
  return inShare(tokenHash, async (db, packageId) => {
    const [row] = await db
      .update(t)
      .set({ shareAccessCount: sql`${t.shareAccessCount} + 1` })
      .where(
        and(
          eq(t.id, packageId),
          eq(t.shareTokenHash, tokenHash),
          shareIsActive,
        ),
      )
      .returning({
        id: t.id,
        orgId: t.orgId,
        period: t.period,
        filePath: t.filePath,
      });
    if (!row?.filePath) return null;
    return { ...row, filePath: row.filePath };
  });
}

/** Gives a claimed download back, for example when the file could not be read. */
export async function releaseDownload(
  tokenHash: string,
  packageId: string,
): Promise<void> {
  await inShare(tokenHash, async (db) => {
    await db
      .update(t)
      .set({ shareAccessCount: sql`GREATEST(${t.shareAccessCount} - 1, 0)` })
      .where(and(eq(t.id, packageId), eq(t.shareTokenHash, tokenHash)));
    return null;
  });
}
