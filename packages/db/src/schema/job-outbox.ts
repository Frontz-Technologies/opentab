import {
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/**
 * Work to queue after a database change commits. Row id is the queue job id, so
 * a duplicate send runs once. Ten failed attempts sets failed_at and keeps the
 * row for inspection. Payloads hold ids and storage keys only.
 * Retry: UPDATE job_outbox SET failed_at = NULL, attempts = 0, next_attempt_at =
 * now() WHERE id = '<id>';
 */
export const jobOutbox = pgTable(
  "job_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    queue: text("queue").notNull(),
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastError: text("last_error"),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("job_outbox_due_idx")
      .on(table.nextAttemptAt)
      .where(sql`${table.failedAt} IS NULL`),
    index("job_outbox_org_idx").on(table.orgId),
    orgIsolation(table.orgId),
  ],
);

export type JobOutboxRow = typeof jobOutbox.$inferSelect;
export type NewJobOutboxRow = typeof jobOutbox.$inferInsert;
