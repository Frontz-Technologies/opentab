import {
  char,
  check,
  date,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** Statutory tax rates per country and category, shared by every organisation. */
export const taxRates = pgTable(
  "tax_rate",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryCode: char("country_code", { length: 2 }).notNull(),
    taxType: text("tax_type").notNull(),
    categoryCode: varchar("category_code", { length: 10 }).notNull(),
    rate: numeric("rate", { precision: 7, scale: 4 }),
    validFrom: date("valid_from", { mode: "string" }).notNull(),
    validTo: date("valid_to", { mode: "string" }),
    sourceUrl: text("source_url").notNull(),
    reviewedOn: date("reviewed_on", { mode: "string" }).notNull(),
    labelKey: varchar("label_key", { length: 60 }).notNull(),
  },
  (t) => [
    // A rate of no value (category O) counts as one value, so it can't be seeded twice.
    unique("tax_rate_unique_idx")
      .on(t.countryCode, t.taxType, t.categoryCode, t.rate, t.validFrom)
      .nullsNotDistinct(),
    check("tax_rate_finite", sql`${t.rate} <> 'NaN'`),
    check(
      "tax_rate_type_valid",
      sql`${t.taxType} in ('vat','withholding','stamp_duty','fee','other')`,
    ),
    check(
      "tax_rate_valid_range",
      sql`${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`,
    ),
    check("tax_rate_rate_range", sql`${t.rate} is null or ${t.rate} >= 0`),
  ],
);

export type TaxRate = typeof taxRates.$inferSelect;
export type NewTaxRate = typeof taxRates.$inferInsert;
