import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("ai_chat_thread_org_user_updated_idx").on(
      table.orgId,
      table.userId,
      table.updatedAt,
    ),
    orgIsolation(table.orgId),
  ],
);

export type AiChatThread = typeof aiChatThreads.$inferSelect;
export type NewAiChatThread = typeof aiChatThreads.$inferInsert;
