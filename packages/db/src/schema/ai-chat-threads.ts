import {
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { users } from "./users";
import { orgIsolation } from "./tenancy";

/**
 * One AI assistant conversation, private to its user in one organisation.
 * messagesJson is the server's single source of history.
 */
export const aiChatThreads = pgTable(
  "ai_chat_thread",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    messagesJson: text("messages_json").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("ai_chat_thread_org_user_updated_idx").on(
      table.orgId,
      table.userId,
      table.updatedAt,
    ),
    // Target of the composite foreign key of `proposal`.
    unique("ai_chat_thread_org_id_id_unique").on(table.orgId, table.id),
    orgIsolation(table.orgId),
  ],
);

export type AiChatThread = typeof aiChatThreads.$inferSelect;
export type NewAiChatThread = typeof aiChatThreads.$inferInsert;
