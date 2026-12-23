import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { db as sharedDb } from "@/lib/db";

// Every function takes the connection last. A capability passes its
// transaction; the worker leaves it out and gets the shared pool.

/** `connector_sync_state.connector` value for one mailbox. */
function mailboxConnector(accountId: string): string {
  return `mailbox:${accountId}`;
}

export async function readSyncState(
  orgId: string,
  accountId: string,
  db: Db = sharedDb,
) {
  const [row] = await db
    .select()
    .from(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, mailboxConnector(accountId)),
      ),
    );
  return row ?? null;
}

async function accountExists(
  orgId: string,
  accountId: string,
  db: Db,
): Promise<boolean> {
  const [account] = await db
    .select({ id: mailboxAccounts.id })
    .from(mailboxAccounts)
    .where(
      and(eq(mailboxAccounts.id, accountId), eq(mailboxAccounts.orgId, orgId)),
    );
  return Boolean(account);
}

export interface SyncStatePatch {
  cursorJson?: unknown;
  lastStartedAt?: Date;
  lastSuccessAt?: Date;
  lastError?: string | null;
  lastCountsJson?: unknown;
}

/**
 * Upserts the sync row, but only while the account still exists, so a poll
 * that outlives `deleteMailboxAccount` cannot bring the row back.
 */
export async function writeSyncState(
  orgId: string,
  accountId: string,
  patch: SyncStatePatch,
  db: Db = sharedDb,
): Promise<void> {
  if (!(await accountExists(orgId, accountId, db))) return;
  const connector = mailboxConnector(accountId);
  const values = { ...patch, updatedAt: new Date() };
  await db
    .insert(connectorSyncStates)
    .values({ orgId, connector, ...values })
    .onConflictDoUpdate({
      target: [connectorSyncStates.orgId, connectorSyncStates.connector],
      set: values,
    });
}

/** Forgets the saved error: the login was fixed or a test went through. */
export async function clearSyncError(
  orgId: string,
  accountId: string,
  db: Db = sharedDb,
): Promise<void> {
  await db
    .update(connectorSyncStates)
    .set({ lastError: null, updatedAt: new Date() })
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, mailboxConnector(accountId)),
      ),
    );
}

/**
 * Moves the cursor only if it still holds what this run last saw; false means
 * another run moved it, a reset cleared it, or the account is gone. The caller
 * must stop and never write again. This keeps two runs of one mailbox from
 * rewinding each other.
 */
export async function swapCursor(
  orgId: string,
  accountId: string,
  expected: unknown,
  next: unknown,
  db: Db = sharedDb,
): Promise<boolean> {
  if (!(await accountExists(orgId, accountId, db))) return false;
  const same =
    expected === null || expected === undefined
      ? isNull(connectorSyncStates.cursorJson)
      : sql`${connectorSyncStates.cursorJson} = ${JSON.stringify(expected)}::jsonb`;
  const rows = await db
    .update(connectorSyncStates)
    .set({ cursorJson: next, updatedAt: new Date() })
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, mailboxConnector(accountId)),
        same,
      ),
    )
    .returning({ id: connectorSyncStates.id });
  return rows.length === 1;
}

export async function deleteSyncState(
  orgId: string,
  accountId: string,
  db: Db = sharedDb,
): Promise<void> {
  await db
    .delete(connectorSyncStates)
    .where(
      and(
        eq(connectorSyncStates.orgId, orgId),
        eq(connectorSyncStates.connector, mailboxConnector(accountId)),
      ),
    );
}
