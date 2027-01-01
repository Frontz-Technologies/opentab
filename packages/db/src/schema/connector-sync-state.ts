import {
  pgTable,
  uuid,
  varchar,
  text,
  timestamp,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

export const connectorSyncStates = pgTable(
  "connector_sync_state",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    // e.g. "mydata:received", "mailbox:<id>"
    connector: varchar("connector", { length: 100 }).notNull(),
    cursorJson: jsonb("cursor_json"),
    lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastCountsJson: jsonb("last_counts_json"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("connector_sync_state_org_connector_idx").on(
      table.orgId,
      table.connector,
    ),
    orgIsolation(table.orgId),
  ],
);

export type ConnectorSyncState = typeof connectorSyncStates.$inferSelect;
export type NewConnectorSyncState = typeof connectorSyncStates.$inferInsert;
