import "server-only";
import { and, eq } from "drizzle-orm";
import { connectorSyncStates, mailboxAccounts } from "@opentab/db/schema";
import { db } from "@/lib/db";

/** `connector_sync_state.connector` value for one mailbox. */
export function mailboxConnector(accountId: string): string {
  return `mailbox:${accountId}`;
}

export async function readSyncState(orgId: string, accountId: string) {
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
): Promise<void> {
  const [account] = await db
    .select({ id: mailboxAccounts.id })
    .from(mailboxAccounts)
    .where(
      and(eq(mailboxAccounts.id, accountId), eq(mailboxAccounts.orgId, orgId)),
    );
  if (!account) return;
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

export async function deleteSyncState(
  orgId: string,
  accountId: string,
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
