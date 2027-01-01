import {
  check,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { documents } from "./documents";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { LINK_PAIRS, quoted } from "../rules";

/** Directed link between two documents, e.g. a credit note against an invoice. */
export const documentLinks = pgTable(
  "document_link",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    fromDocumentId: uuid("from_document_id").notNull(),
    toDocumentId: uuid("to_document_id").notNull(),
    type: text("type").notNull(),
    // Credits only: the part of the credit note that belongs to the target invoice (BG-3 lets
    // a credit note name several). Null when the source names no split; it then reduces no balance.
    amount: numeric("amount", { precision: 15, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "document_link_from_fk",
      columns: [t.orgId, t.fromDocumentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "document_link_to_fk",
      columns: [t.orgId, t.toDocumentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("restrict"),
    uniqueIndex("document_link_unique_idx").on(
      t.fromDocumentId,
      t.toDocumentId,
      t.type,
    ),
    // One index for both lookups: with a second one on org_id alone, a table without
    // statistics is read through both, over all links of the org for every document.
    index("document_link_org_to_idx").on(t.orgId, t.toDocumentId),
    check(
      "document_link_type_valid",
      sql`${t.type} in (${sql.raw(quoted(Object.keys(LINK_PAIRS)))})`,
    ),
    check(
      "document_link_amount_valid",
      sql`${t.amount} IS NULL OR (${t.type} = 'credits' AND ${t.amount} > 0 AND ${t.amount} <> 'NaN')`,
    ),
    check(
      "document_link_not_self",
      sql`${t.fromDocumentId} <> ${t.toDocumentId}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type DocumentLink = typeof documentLinks.$inferSelect;
export type NewDocumentLink = typeof documentLinks.$inferInsert;
