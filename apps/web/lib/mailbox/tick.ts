import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { enqueueMailboxPoll } from "@/lib/jobs";
import { createLogger } from "@/lib/logging";
import { removeExpiredNotInvoiceFiles } from "./expire";

const log = createLogger("job:mailbox-poll-tick");

/**
 * Retry delay after a refused login or certificate failure. Six hours keeps one
 * bad login from locking an account.
 */
export const REFUSED_RETRY_MS = 6 * 60 * 60 * 1000;
/** These cannot get better without a save: no point in trying again. */
const WAIT_FOR_SAVE = new Set([
  "unsafe_host",
  "invalid_port",
  "not_configured",
]);
const REFUSED = new Set(["auth_failed", "tls_failed"]);

export interface MailboxDueInput {
  /** Last change of the settings. */
  savedAt: Date;
  lastStartedAt: Date | null;
  lastError: string | null;
}

/**
 * Whether a mailbox gets a poll at this tick. A refused login waits six hours;
 * an unusable host or port waits for a save. A save after the last start always triggers a poll.
 */
export function isMailboxDue(a: MailboxDueInput, now: Date): boolean {
  if (a.lastStartedAt === null || a.savedAt > a.lastStartedAt) return true;
  if (a.lastError && WAIT_FOR_SAVE.has(a.lastError)) return false;
  if (a.lastError && REFUSED.has(a.lastError)) {
    return now.getTime() - a.lastStartedAt.getTime() >= REFUSED_RETRY_MS;
  }
  return true;
}

/**
 * Queues a poll for every enabled mailbox that is due. A failed queue never
 * stops the others; also prunes old non-invoice files.
 */
export async function processMailboxTick(
  now: Date = new Date(),
): Promise<{ due: number; queued: number }> {
  const rows = await db
    .select({
      id: mailboxAccounts.id,
      orgId: mailboxAccounts.orgId,
      savedAt: mailboxAccounts.updatedAt,
      lastStartedAt: connectorSyncStates.lastStartedAt,
      lastError: connectorSyncStates.lastError,
    })
    .from(mailboxAccounts)
    .leftJoin(
      connectorSyncStates,
      and(
        eq(connectorSyncStates.orgId, mailboxAccounts.orgId),
        eq(
          connectorSyncStates.connector,
          sql`'mailbox:' || ${mailboxAccounts.id}::text`,
        ),
      ),
    )
    .where(eq(mailboxAccounts.enabled, true));

  const due = rows.filter((r) => isMailboxDue(r, now));
  let queued = 0;
  for (const r of due) {
    try {
      await enqueueMailboxPoll(r.orgId, r.id);
      queued++;
    } catch {
      log.warn("could not queue a mailbox poll");
    }
  }
  // Retention of old files: every organisation, whatever its mailbox does.
  let removed = 0;
  try {
    removed = await removeExpiredNotInvoiceFiles(now);
  } catch {
    log.warn("removing old files failed");
  }
  log.info("mailbox tick", {
    mailboxes: rows.length,
    due: due.length,
    queued,
    removed,
  });
  return { due: due.length, queued };
}
