import {
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { users } from "./users";

/**
 * Claimed and answered in the command's transaction, so a retry gets the same
 * answer. A key is never released, only purged after 24 hours.
 */
export const idempotencyKeys = pgTable(
  "idempotency_key",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: varchar("key", { length: 255 }).notNull(),
    capability: text("capability").notNull(),
    inputHash: varchar("input_hash", { length: 64 }).notNull(),
    response: jsonb("response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Null while after-commit hooks are still running, or were lost with the process.
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId, t.key] }),
    index("idempotency_key_created_idx").on(t.createdAt),
    orgIsolation(t.orgId),
  ],
);
