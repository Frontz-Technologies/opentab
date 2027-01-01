import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

export const MAILBOX_SECURITY = {
  TLS: "tls",
  STARTTLS: "starttls",
} as const;

export const mailboxAccounts = pgTable(
  "mailbox_account",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    preset: varchar("preset", { length: 30 }).notNull(),
    host: varchar("host", { length: 255 }).notNull(),
    port: integer("port").notNull(),
    security: varchar("security", { length: 10 }).notNull().default("tls"),
    username: varchar("username", { length: 255 }).notNull(),
    passwordEncrypted: text("password_encrypted").notNull(),
    folder: varchar("folder", { length: 255 }).notNull().default("INBOX"),
    enabled: boolean("enabled").notNull().default(true),
    maxAgeDays: integer("max_age_days").notNull().default(60),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mailbox_account_org_idx").on(table.orgId),
    orgIsolation(table.orgId),
  ],
);

export type MailboxAccount = typeof mailboxAccounts.$inferSelect;
export type NewMailboxAccount = typeof mailboxAccounts.$inferInsert;
