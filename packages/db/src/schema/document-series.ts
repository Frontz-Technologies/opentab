import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/** Numbering series per document kind, holding the next number to hand out. */
export const documentSeries = pgTable(
  "document_series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    prefix: varchar("prefix", { length: 20 }).notNull(),
    nextNumber: integer("next_number").notNull().default(1),
    digitCount: integer("digit_count").notNull().default(4),
    includeYear: boolean("include_year").notNull().default(false),
    pattern: text("pattern"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("document_series_org_id_id_idx").on(t.orgId, t.id),
    uniqueIndex("document_series_org_kind_prefix_idx").on(
      t.orgId,
      t.kind,
      t.prefix,
    ),
    uniqueIndex("document_series_default_idx")
      .on(t.orgId, t.kind)
      .where(sql`${t.isDefault}`),
    check("document_series_next_number_positive", sql`${t.nextNumber} >= 1`),
    check(
      "document_series_digit_count_range",
      sql`${t.digitCount} between 1 and 12`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type DocumentSeries = typeof documentSeries.$inferSelect;
export type NewDocumentSeries = typeof documentSeries.$inferInsert;
