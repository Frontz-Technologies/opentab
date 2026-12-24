import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

// Kinds that are numbered by a series; the bill kinds carry the supplier's number.
// apps/web/__tests__/db/document-kind-lists.test.ts compares this list with lib/books.
const SALE_KINDS = [
  "invoice",
  "credit_note",
  "debit_note",
  "proforma",
  "quote",
];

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
    // Target of the document key: a document's series is of the document's own kind.
    unique("document_series_org_id_kind_key").on(t.orgId, t.id, t.kind),
    check(
      "document_series_kind_valid",
      sql.raw(`kind IN (${SALE_KINDS.map((k) => `'${k}'`).join(", ")})`),
    ),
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
