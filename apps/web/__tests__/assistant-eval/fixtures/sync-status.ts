// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  connectorSyncStates,
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import type { TestDb } from "../../helpers/tool-catalogue-db";
import {
  seedMailboxAccount,
  seedMailboxSync,
} from "../../helpers/mailbox-sync";

export const ORG_SYNC = "88888888-8888-4888-8888-888888888888";
/** Company whose mailbox is connected but has no sync row at all yet. */
export const ORG_SYNC_NEW_MAILBOX = "99999999-9999-4999-8999-999999999999";
const MAILBOX_SYNC = "aaaaaaaa-0000-4000-8000-000000000001";
const MAILBOX_NEW = "aaaaaaaa-0000-4000-8000-000000000002";

const mailboxAccount = (id: string) => ({
  id,
  preset: "custom",
  host: "imap.example.test",
  port: 993,
  username: "fictional-user",
  passwordEncrypted: "encrypted-placeholder",
});

/** myDATA connected and one mailbox: received ok, transmitted failing, mailbox never finished a run. */
export async function seedSyncStatus(db: TestDb): Promise<void> {
  await db.insert(organisations).values({
    id: ORG_SYNC,
    name: "Sync",
    slug: "sync",
    timeZone: "Europe/Athens",
    countryCode: "GR",
    defaultCurrency: "EUR",
  });
  await db.insert(countryIntegrationCredentials).values({
    orgId: ORG_SYNC,
    countryCode: "GR",
    kind: "mydata",
    configJson: {},
  });
  await db.insert(connectorSyncStates).values([
    {
      orgId: ORG_SYNC,
      connector: "mydata:received",
      lastStartedAt: new Date("2026-03-14T08:30:00Z"),
      lastSuccessAt: new Date("2026-03-14T08:30:00Z"),
      lastCountsJson: { created: 9, linked: 3 },
    },
    {
      orgId: ORG_SYNC,
      connector: "mydata:transmitted",
      lastStartedAt: new Date("2026-03-14T06:00:00Z"),
      lastSuccessAt: new Date("2026-03-13T12:00:00Z"),
      lastError: "auth:101",
    },
  ]);
  await seedMailboxSync(db, ORG_SYNC, {
    account: mailboxAccount(MAILBOX_SYNC),
    lastStartedAt: new Date("2026-03-14T11:00:00Z"),
  });
}

/** Only a mailbox account, no sync row: the first run has not started. */
export async function seedNewMailbox(db: TestDb): Promise<void> {
  await db.insert(organisations).values({
    id: ORG_SYNC_NEW_MAILBOX,
    name: "New mailbox",
    slug: "sync-new-mailbox",
    timeZone: "Europe/Athens",
    countryCode: "GR",
    defaultCurrency: "EUR",
  });
  await seedMailboxAccount(
    db,
    ORG_SYNC_NEW_MAILBOX,
    mailboxAccount(MAILBOX_NEW),
  );
}
