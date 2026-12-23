import { and, eq, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import {
  expenseAttachments,
  fxRateCache,
  inboundDocuments,
  jobOutbox,
  mailboxAccounts,
} from "@opentab/db/schema";
import { systemDb } from "./system-pool";

/** A claimed outbox row: where to deliver it, never what a tenant stored. */
export type ClaimedOutboxRow = {
  id: string;
  orgId: string;
  queue: string;
  payload: unknown;
  attempts: number;
};

/** A stored file a backup must copy next to the dump. */
export type BackupFileRow = {
  path: string;
  size: number;
  sha256: string | null;
};

/**
 * Lookups that run as the system role, across organisations. Each one is a
 * named function that returns routing keys or runs one maintenance statement;
 * no tenant row leaves this module. Only `lib/jobs` may use it (ESLint).
 */
export const system = {
  /**
   * Claims due outbox rows with SKIP LOCKED and pushes their next attempt
   * back with exponential backoff, so a crashed drain retries later.
   */
  async claimDueOutboxRows(limit: number): Promise<ClaimedOutboxRow[]> {
    const db = systemDb();
    return db
      .update(jobOutbox)
      .set({
        attempts: sql`${jobOutbox.attempts} + 1`,
        nextAttemptAt: sql`now() + make_interval(secs => LEAST(3600, 60 * power(2, ${jobOutbox.attempts})))`,
      })
      .where(
        inArray(
          jobOutbox.id,
          db
            .select({ id: jobOutbox.id })
            .from(jobOutbox)
            .where(
              and(
                isNull(jobOutbox.failedAt),
                lte(jobOutbox.nextAttemptAt, sql`now()`),
              ),
            )
            .orderBy(jobOutbox.nextAttemptAt)
            .limit(limit)
            .for("update", { skipLocked: true }),
        ),
      )
      .returning({
        id: jobOutbox.id,
        orgId: jobOutbox.orgId,
        queue: jobOutbox.queue,
        payload: jobOutbox.payload,
        attempts: jobOutbox.attempts,
      });
  },

  /** Removes a delivered outbox row. */
  async deleteOutboxRow(row: { id: string; orgId: string }): Promise<void> {
    await systemDb()
      .delete(jobOutbox)
      .where(and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.orgId)));
  },

  /** Records a failed delivery; `giveUp` abandons the row. */
  async markOutboxRowFailed(
    row: { id: string; orgId: string },
    lastError: string,
    giveUp: boolean,
  ): Promise<void> {
    await systemDb()
      .update(jobOutbox)
      .set({ lastError, ...(giveUp ? { failedAt: new Date() } : {}) })
      .where(and(eq(jobOutbox.id, row.id), eq(jobOutbox.orgId, row.orgId)));
  },

  /** Stores exchange rates in the cache; a rate already stored stays. */
  async insertFxRates(
    rows: (typeof fxRateCache.$inferInsert)[],
  ): Promise<void> {
    await systemDb().insert(fxRateCache).values(rows).onConflictDoNothing();
  },

  /** Deletes exchange rates dated before `cutoff` (YYYY-MM-DD). */
  async pruneFxRates(cutoff: string): Promise<void> {
    await systemDb().delete(fxRateCache).where(lt(fxRateCache.date, cutoff));
  },

  /** Where to look for mail: the organisation and id of each enabled mailbox. */
  async enabledMailboxes(): Promise<{ orgId: string; id: string }[]> {
    return systemDb()
      .select({ orgId: mailboxAccounts.orgId, id: mailboxAccounts.id })
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.enabled, true));
  },

  /**
   * Opens a repeatable-read snapshot, lists every stored file of every
   * organisation and calls `writeDump` with the snapshot id while it is open,
   * so the dump and the file list agree.
   */
  async withBackupSnapshot(
    writeDump: (snapshot: string) => Promise<void>,
  ): Promise<BackupFileRow[]> {
    return systemDb().transaction(
      async (tx) => {
        const exported = (await tx.execute(
          sql`select pg_export_snapshot() as snapshot`,
        )) as unknown as { snapshot: string }[];
        const row = exported[0];
        const files = await tx
          .selectDistinct({
            path: expenseAttachments.filePath,
            size: expenseAttachments.fileSize,
            sha256: expenseAttachments.fileHash,
          })
          .from(expenseAttachments);
        // Content-hash keys may also be attachments; list each key once,
        // attachment row first. Must match recovery.ts restore-drill query.
        const sources = await tx
          .selectDistinct({
            path: sql<string>`${inboundDocuments.filePath}`,
            size: sql<number>`coalesce(${inboundDocuments.fileSize}, 0)`,
            sha256: inboundDocuments.contentSha256,
          })
          .from(inboundDocuments)
          .where(isNotNull(inboundDocuments.filePath));
        await writeDump(row.snapshot);
        return [...files, ...sources];
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  },
};

export type SystemLookups = typeof system;
