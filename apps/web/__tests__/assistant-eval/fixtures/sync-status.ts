// Fictional data. The expected numbers are worked by hand in ../README.md.
import {
  connectorSyncStates,
  countryIntegrationCredentials,
  organisations,
} from "@opentab/db/schema";
import type { TestDb } from "../../helpers/tool-catalogue-db";

export const ORG_SYNC = "88888888-8888-4888-8888-888888888888";

/** A company with the tax-office connection and one mailbox, in three states. */
export async function seedSyncStatus(db: TestDb): Promise<void> {
  await db.insert(organisations).values({
    id: ORG_SYNC,
    name: "Sync",
    slug: "sync",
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
      lastCountsJson: { fetched: 12, created: 9 },
    },
    {
      orgId: ORG_SYNC,
      connector: "mydata:transmitted",
      lastStartedAt: new Date("2026-03-14T06:00:00Z"),
      lastSuccessAt: new Date("2026-03-13T12:00:00Z"),
      lastError: "auth_failed",
    },
    { orgId: ORG_SYNC, connector: "mailbox:inbox-1" },
  ]);
}
