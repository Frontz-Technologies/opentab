import {
  check,
  date,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { users } from "./users";

/**
 * A date range of an organisation; closing it stops writes dated inside it.
 * A reopen sets `reopenedAt` and keeps the row as history: a period is closed
 * now while that is null.
 */
export const fiscalPeriods = pgTable(
  "fiscal_period",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
    // No index on this column: deleting a user scans this table, which holds a few rows per organisation.
    closedByUserId: text("closed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    reopenedByUserId: text("reopened_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("fiscal_period_org_starts_on_idx")
      .on(t.orgId, t.startsOn)
      .where(sql`${t.reopenedAt} is null`),
    check("fiscal_period_range_valid", sql`${t.endsOn} >= ${t.startsOn}`),
    orgIsolation(t.orgId),
  ],
);

export type FiscalPeriod = typeof fiscalPeriods.$inferSelect;
export type NewFiscalPeriod = typeof fiscalPeriods.$inferInsert;
