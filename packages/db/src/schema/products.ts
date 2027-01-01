import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  numeric,
  timestamp,
  index,
  check,
  unique,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { unitCodeValid } from "./one-of";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { LINE_CATEGORIES, quoted } from "../rules";

export const products = pgTable(
  "product",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    unitPrice: numeric("unit_price", { precision: 19, scale: 6 })
      .notNull()
      .default("0"),
    unitCode: varchar("unit_code", { length: 3 }).notNull().default("C62"),
    categoryCode: varchar("category_code", { length: 2 })
      .notNull()
      .default("S"),
    /** null: the country's default rate on an S product, 0 on the others. */
    rate: numeric("rate", { precision: 7, scale: 4 }),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("product_org_id_id_idx").on(table.orgId, table.id),
    index("product_org_active_idx").on(table.orgId, table.active),
    check("product_unit_price_not_negative", sql`${table.unitPrice} >= 0`),
    check("product_rate_range", sql`${table.rate} between 0 and 100`),
    check("product_unit_code_valid", unitCodeValid(table.unitCode)),
    check(
      "product_category_code_valid",
      sql`${table.categoryCode} in (${sql.raw(quoted(LINE_CATEGORIES))})`,
    ),
    check(
      "product_rate_category_valid",
      sql`${table.rate} is null or (${table.categoryCode} = 'S') = (${table.rate} > 0)`,
    ),
    orgIsolation(table.orgId),
  ],
);

export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
