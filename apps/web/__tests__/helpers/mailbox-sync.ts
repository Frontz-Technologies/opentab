import { and, eq } from "drizzle-orm";
import {
  connectorSyncStates,
  mailboxAccounts,
  type ConnectorSyncState,
  type MailboxAccount,
  type NewConnectorSyncState,
  type NewMailboxAccount,
} from "@opentab/db/schema";
import type { createTestDb } from "@opentab/db/test-utils";

/**
 * The only place a test writes a `mailbox:<id>` sync-state row. The sync
 * status counts such a row only while its mailbox account exists, so a row
 * seeded without the account is ignored and the test silently checks
 * `no_connectors`. The no-restricted-syntax rule for `__tests__` in
 * eslint.config.mjs fails a raw insert elsewhere.
 */
type Db = Awaited<ReturnType<typeof createTestDb>>["db"];

type SyncFields = Partial<
  Omit<NewConnectorSyncState, "id" | "orgId" | "connector">
>;

export type SeedMailboxSyncOptions = SyncFields & {
  /** Overrides on the account row, for example `{ enabled: false }`. */
  account?: Partial<Omit<NewMailboxAccount, "orgId">>;
  /** Use a mailbox that already exists in the org instead of a new one. */
  accountId?: string;
};

const ACCOUNT_DEFAULTS = {
  preset: "custom",
  host: "imap.example.test",
  port: 993,
  username: "box-user",
  passwordEncrypted: "encrypted-secret",
} as const;

/** A mailbox account with no sync row yet: the first run has not started. */
export async function seedMailboxAccount(
  db: Db,
  orgId: string,
  account: SeedMailboxSyncOptions["account"] = {},
): Promise<MailboxAccount> {
  const [row] = await db
    .insert(mailboxAccounts)
    .values({ ...ACCOUNT_DEFAULTS, ...account, orgId })
    .returning();
  return row;
}

/**
 * Seeds a mailbox account with its sync-state row. Pass accountId when the
 * account already exists; it must belong to orgId, or this throws.
 */
export async function seedMailboxSync(
  db: Db,
  orgId: string,
  { account: accountOver, accountId, ...sync }: SeedMailboxSyncOptions = {},
): Promise<{ account: MailboxAccount; state: ConnectorSyncState }> {
  let account: MailboxAccount;
  if (accountId) {
    const [existing] = await db
      .select()
      .from(mailboxAccounts)
      .where(
        and(
          eq(mailboxAccounts.id, accountId),
          eq(mailboxAccounts.orgId, orgId),
        ),
      );
    if (!existing) throw new Error(`no mailbox ${accountId} in org ${orgId}`);
    account = existing;
  } else {
    account = await seedMailboxAccount(db, orgId, accountOver);
  }
  const [state] = await db
    .insert(connectorSyncStates)
    .values({ ...sync, orgId, connector: `mailbox:${account.id}` })
    .returning();
  return { account, state };
}

/**
 * Writes sync rows whose mailbox account is deleted, the only way to create
 * such a row. Use for tests asserting orphan rows stay hidden.
 */
export async function seedOrphanMailboxSync(
  db: Db,
  orgId: string,
  accountIds: string[],
  sync: SyncFields = {},
): Promise<void> {
  await db
    .insert(connectorSyncStates)
    .values(
      accountIds.map((id) => ({ ...sync, orgId, connector: `mailbox:${id}` })),
    );
}
