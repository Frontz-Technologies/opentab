import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/**
 * One row per model call, written after it finishes. Never updated. Holds
 * counts and ids only: no prompt, no answer, no key. `cost_micros` is millionths
 * of a US dollar and is null when the model has no configured price.
 * When the provider reports no usage (a stopped or broken stream, or an
 * endpoint that sends no totals) the row holds an ESTIMATE: UTF-8 bytes / 2
 * for input and / 3 for output, rounded up, per missing total. Each file or image part adds a fixed
 * charge, whatever its size (`FILE_PART_TOKENS`).
 */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    keySource: text("key_source").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }),
    status: text("status").notNull(),
    threadId: uuid("thread_id"),
  },
  (table) => [
    index("ai_usage_org_occurred_idx").on(table.orgId, table.occurredAt.desc()),
    check(
      "ai_usage_feature_check",
      sql`${table.feature} in ('chat', 'extraction', 'import_match', 'connection_test')`,
    ),
    check(
      "ai_usage_key_source_check",
      sql`${table.keySource} in ('deployment', 'org')`,
    ),
    check(
      "ai_usage_status_check",
      sql`${table.status} in ('ok', 'error', 'aborted')`,
    ),
    orgIsolation(table.orgId),
  ],
);

export type AiUsageRow = typeof aiUsage.$inferSelect;
export type NewAiUsageRow = typeof aiUsage.$inferInsert;
