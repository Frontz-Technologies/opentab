import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import {
  accountantPackages,
  countryIntegrationCredentials,
  files,
  idempotencyKeys,
  inboxItems,
  jobOutbox,
  mailboxAccounts,
  proposals,
} from "@opentab/db/schema";
import { cleanQueryErrors } from "@opentab/db/query-error";
import { pdfDue } from "./pdf-due";
import { systemDb } from "./system-pool";

/** A claimed outbox row: where to deliver it, never what a tenant stored. */
export type ClaimedOutboxRow = {
  id: string;
  orgId: string;
  queue: string;
  payload: unknown;
  attempts: number;
};

/**
 * Runs across organisations: routing keys or one maintenance statement only. No
 * tenant row leaves this module; ESLint limits importers.
 */
const lookups = {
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

  /** Where to look for mail: the organisation and id of each enabled mailbox. */
  async enabledMailboxes(): Promise<{ orgId: string; id: string }[]> {
    return systemDb()
      .select({ orgId: mailboxAccounts.orgId, id: mailboxAccounts.id })
      .from(mailboxAccounts)
      .where(eq(mailboxAccounts.enabled, true));
  },

  /** Where to look for files to remove: the organisations that have any. */
  async orgsWithFiles(): Promise<string[]> {
    const rows = await systemDb()
      .selectDistinct({ orgId: files.orgId })
      .from(files);
    return rows.map((r) => r.orgId);
  },

  /** Where to look for package files to remove: the organisations that have any package. */
  async orgsWithPackages(): Promise<string[]> {
    const rows = await systemDb()
      .selectDistinct({ orgId: accountantPackages.orgId })
      .from(accountantPackages);
    return rows.map((r) => r.orgId);
  },

  /** Organisations that may have a PDF to fetch: the link is checked in each organisation's own scope. */
  async orgsWithDuePdfs(now: Date): Promise<string[]> {
    const rows = await systemDb()
      .selectDistinct({ orgId: inboxItems.orgId })
      .from(inboxItems)
      .where(pdfDue(now));
    return rows.map((r) => r.orgId);
  },

  /**
   * Returns the organisation, country and kind of each active credential,
   * nothing from the credential itself. One organisation when `orgId` is given.
   */
  async activeIntegrationCredentials(
    orgId?: string,
  ): Promise<{ orgId: string; countryCode: string; kind: string }[]> {
    const c = countryIntegrationCredentials;
    return systemDb()
      .select({ orgId: c.orgId, countryCode: c.countryCode, kind: c.kind })
      .from(c)
      .where(and(eq(c.isActive, true), orgId ? eq(c.orgId, orgId) : undefined));
  },

  /**
   * Deletes idempotency keys older than 24 hours by the database clock and returns how
   * many went. Reads `created_at` only: the role may never read an answer.
   */
  async purgeIdempotencyKeys(): Promise<number> {
    const gone = await systemDb()
      .delete(idempotencyKeys)
      .where(sql`${idempotencyKeys.createdAt} < now() - interval '24 hours'`)
      .returning({ createdAt: idempotencyKeys.createdAt });
    return gone.length;
  },

  /**
   * Deletes proposals 30 days after the decision, or after expiry when none came, by the
   * database clock, and returns how many went. Reads dates and status only.
   */
  async purgeProposals(): Promise<number> {
    const gone = await systemDb()
      .delete(proposals)
      .where(
        sql`(${proposals.status} = 'pending' and ${proposals.expiresAt} < now() - interval '30 days')
          or (${proposals.status} <> 'pending' and ${proposals.decidedAt} < now() - interval '30 days')`,
      )
      .returning({ status: proposals.status });
    return gone.length;
  },
};

export const system = Object.fromEntries(
  Object.entries(lookups).map(([name, lookup]) => [
    name,
    (...args: unknown[]) =>
      cleanQueryErrors(() =>
        (lookup as (...a: unknown[]) => Promise<unknown>)(...args),
      ),
  ]),
) as typeof lookups;

export type SystemLookups = typeof lookups;
