import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import { enqueueMailboxPoll, type SystemJobContext } from "@/lib/jobs";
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

/** What the tick needs from the job: system lookups and the per-org fan-out. */
export type MailboxTickContext = Pick<
  SystemJobContext,
  "system" | "forEachOrg"
>;

/**
 * Queues a poll for every enabled mailbox that is due. The system role only
 * names the mailboxes; each organisation's sync state is read in its own
 * scope. A failed queue never stops the others; also prunes old non-invoice
 * files.
 */
export async function processMailboxTick(
  { system, forEachOrg }: MailboxTickContext,
  now: Date = new Date(),
): Promise<{ due: number; queued: number }> {
  const mailboxes = await system.enabledMailboxes();
  const byOrg = new Map<string, string[]>();
  for (const { orgId, id } of mailboxes) {
    byOrg.set(orgId, [...(byOrg.get(orgId) ?? []), id]);
  }

  let due = 0;
  let queued = 0;
  await forEachOrg(byOrg.keys(), async (orgId, inOrg) => {
    const rows = await inOrg((tx) =>
      tx
        .select({
          id: mailboxAccounts.id,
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
        .where(
          and(
            eq(mailboxAccounts.enabled, true),
            inArray(mailboxAccounts.id, byOrg.get(orgId)!),
          ),
        ),
    );
    for (const r of rows.filter((r) => isMailboxDue(r, now))) {
      due++;
      try {
        await enqueueMailboxPoll(orgId, r.id);
        queued++;
      } catch {
        log.warn("could not queue a mailbox poll");
      }
    }
  });
  // Retention of old files: every organisation, whatever its mailbox does.
  let removed = 0;
  try {
    removed = await removeExpiredNotInvoiceFiles(now);
  } catch {
    log.warn("removing old files failed");
  }
  log.info("mailbox tick", {
    mailboxes: mailboxes.length,
    due,
    queued,
    removed,
  });
  return { due, queued };
}
