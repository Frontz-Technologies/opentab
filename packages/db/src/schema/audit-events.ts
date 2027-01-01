import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/** One row per attempted command. Append-only: opentab_app has no UPDATE or DELETE (scripts/access.mjs). */
export const auditEvents = pgTable(
  "audit_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    actorKind: text("actor_kind").notNull(), // user | agent | mcp_client | system
    // No foreign key: a row never changes, also not when the user is deleted.
    userId: text("user_id"),
    mcpClientId: text("mcp_client_id"),
    channel: text("channel").notNull(), // web | agent | mcp | job
    capability: text("capability").notNull(),
    entity: text("entity").notNull(),
    entityId: text("entity_id"), // not always a uuid
    inputHash: varchar("input_hash", { length: 64 }),
    outcome: text("outcome").notNull(), // "ok" or a capability error code; no CHECK
    approvalId: uuid("approval_id"), // a later change adds the foreign key
    idempotencyKey: varchar("idempotency_key", { length: 255 }),
    traceId: varchar("trace_id", { length: 32 }),
    // A background job: which one, and the inbox item that caused the write.
    causeJob: text("cause_job"),
    causeInboxItemId: uuid("cause_inbox_item_id"),
  },
  (t) => [
    // Ascending on purpose: PostgreSQL reads it backwards for `order by occurred_at desc`.
    // A `.desc()` index is DESC NULLS LAST, which that query cannot use.
    index("audit_event_org_occurred_idx").on(t.orgId, t.occurredAt),
    check(
      "audit_event_actor_kind_check",
      sql`${t.actorKind} in ('user', 'agent', 'mcp_client', 'system')`,
    ),
    check(
      "audit_event_cause_job_check",
      sql`(${t.actorKind} = 'system') = (${t.causeJob} is not null)`,
    ),
    check(
      "audit_event_channel_check",
      sql`${t.channel} in ('web', 'agent', 'mcp', 'job')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type NewAuditEvent = typeof auditEvents.$inferInsert;
