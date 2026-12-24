import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { aiChatThreads } from "./ai-chat-threads";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { users } from "./users";

/**
 * A write an agent or MCP client asked for, waiting for the user or already run.
 * `status` is pending, done, rejected or withdrawn; "expired" is computed from
 * `expires_at`. The run claims the row in the command's own transaction, so a
 * proposal runs once. Rows are deleted 30 days after the decision or expiry.
 */
export const proposals = pgTable(
  "proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    actorKind: text("actor_kind").notNull(),
    // Null for MCP. The row goes with its thread.
    threadId: uuid("thread_id"),
    mcpClientId: text("mcp_client_id"),
    capability: text("capability").notNull(),
    recordId: text("record_id"),
    // As sent, never as parsed: a parsed value cannot be parsed again.
    input: jsonb("input").notNull(),
    editedInput: jsonb("edited_input"),
    // What the user sees and what a run must change.
    diff: jsonb("diff").notNull(),
    revision: integer("revision").notNull().default(1),
    status: text("status").notNull().default("pending"),
    decidedBy: text("decided_by"),
    note: text("note"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      columns: [t.orgId, t.threadId],
      foreignColumns: [aiChatThreads.orgId, aiChatThreads.id],
    }).onDelete("cascade"),
    index("proposal_org_user_created_idx").on(t.orgId, t.userId, t.createdAt),
    index("proposal_org_thread_idx").on(t.orgId, t.threadId),
    check("proposal_channel_check", sql`${t.channel} in ('agent', 'mcp')`),
    check(
      "proposal_actor_kind_check",
      sql`${t.actorKind} in ('agent', 'mcp_client')`,
    ),
    check(
      "proposal_status_check",
      sql`${t.status} in ('pending', 'done', 'rejected', 'withdrawn')`,
    ),
    check("proposal_decided_by_check", sql`${t.decidedBy} in ('user', 'auto')`),
    check("proposal_note_length_check", sql`char_length(${t.note}) <= 500`),
    // A cut card would hide something: a larger input is refused, never cut.
    check(
      "proposal_size_check",
      sql`octet_length(${t.input}::text) + octet_length(${t.diff}::text) <= 32768 and coalesce(octet_length(${t.editedInput}::text), 0) <= 32768`,
    ),
    orgIsolation(t.orgId),
  ],
);
