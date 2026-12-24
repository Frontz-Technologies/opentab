import {
  check,
  foreignKey,
  index,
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
    index("document_link_org_idx").on(t.orgId),
    index("document_link_to_idx").on(t.toDocumentId),
    check(
      "document_link_type_valid",
      sql`${t.type} in ('credits','debits','converted_from')`,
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
