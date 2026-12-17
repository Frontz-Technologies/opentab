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

/**
 * Work that must be queued once a database change commits. The row is written
 * in the same transaction as the change; a repeating worker job moves it to
 * the queue and deletes it. The row id is the queue job id, so a row sent
 * twice runs once. A row that fails ten times gets `failed_at` and is kept
 * for inspection. Payloads hold ids and storage keys only.
 *
 * Operator: find dead rows with
 * `SELECT id, queue, last_error FROM job_outbox WHERE failed_at IS NOT NULL;`
 * and retry one with `UPDATE job_outbox SET failed_at = NULL, attempts = 0,
 * next_attempt_at = now() WHERE id = '<id>';`.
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
  ],
);

export type JobOutboxRow = typeof jobOutbox.$inferSelect;
export type NewJobOutboxRow = typeof jobOutbox.$inferInsert;
