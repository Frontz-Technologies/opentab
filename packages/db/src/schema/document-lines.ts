import {
  check,
  foreignKey,
  integer,
  numeric,
  pgTable,
  text,
  unique,
  index,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql, type SQLWrapper } from "drizzle-orm";
import { documents } from "./documents";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { products } from "./products";

/** A UN/ECE rec 20 unit the books know; lines and products take the same. */
export const unitCodeValid = (column: SQLWrapper) =>
  sql`${column} is null or ${column} in ('C62','HUR','DAY','E48','MON','KGM','LTR','MTR','KMT','MTK')`;

/** One priced line of a document. */
export const documentLines = pgTable(
  "document_line",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull(),
    position: integer("position").notNull(),
    productId: uuid("product_id"),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    quantity: numeric("quantity", { precision: 15, scale: 4 }).notNull(),
    unitCode: varchar("unit_code", { length: 3 }),
    unitPrice: numeric("unit_price", { precision: 19, scale: 6 }).notNull(),
    netAmount: numeric("net_amount", { precision: 15, scale: 2 }).notNull(),
  },
  (t) => [
    // Target of the line tax key: a tax row names its line and that line's own document.
    unique("document_line_org_document_id_key").on(t.orgId, t.documentId, t.id),
    foreignKey({
      name: "document_line_document_fk",
      columns: [t.orgId, t.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "document_line_product_fk",
      columns: [t.orgId, t.productId],
      foreignColumns: [products.orgId, products.id],
    }).onDelete("set null"),
    uniqueIndex("document_line_position_idx").on(t.documentId, t.position),
    // Serves only lookups by product; without the predicate it wrongly attracts lookups by organisation.
    index("document_line_org_product_idx")
      .on(t.orgId, t.productId)
      .where(sql`${t.productId} IS NOT NULL`),
    check(
      "document_line_finite",
      sql`${t.quantity} <> 'NaN' AND ${t.unitPrice} <> 'NaN' AND ${t.netAmount} <> 'NaN'`,
    ),
    check("document_line_quantity_positive", sql`${t.quantity} > 0`),
    check("document_line_unit_price_nonneg", sql`${t.unitPrice} >= 0`),
    check("document_line_unit_code_valid", unitCodeValid(t.unitCode)),
    orgIsolation(t.orgId),
  ],
);

export type DocumentLine = typeof documentLines.$inferSelect;
export type NewDocumentLine = typeof documentLines.$inferInsert;
