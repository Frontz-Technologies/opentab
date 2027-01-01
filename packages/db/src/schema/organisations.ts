import {
  pgTable,
  uuid,
  varchar,
  integer,
  jsonb,
  timestamp,
  boolean,
} from "drizzle-orm/pg-core";
import { organisationPolicies } from "./tenancy";

export const organisations = pgTable(
  "organisation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 100 }).notNull().unique(),
    taxId: varchar("tax_id", { length: 50 }),
    taxAuthority: varchar("tax_authority", { length: 255 }),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    // One IANA zone, no default: it decides which day "today" is.
    timeZone: varchar("time_zone", { length: 64 }).notNull(),
    // No default: the person chooses the currency of the books.
    defaultCurrency: varchar("default_currency", { length: 3 }).notNull(),
    fiscalYearStart: integer("fiscal_year_start").notNull().default(1),
    addressLine1: varchar("address_line1", { length: 255 }),
    addressLine2: varchar("address_line2", { length: 255 }),
    city: varchar("city", { length: 100 }),
    postalCode: varchar("postal_code", { length: 20 }),
    region: varchar("region", { length: 100 }),
    phone: varchar("phone", { length: 50 }),
    email: varchar("email", { length: 255 }),
    taxSettings: jsonb("tax_settings"),
    setupCompletedSteps: jsonb("setup_completed_steps")
      .notNull()
      .$type<string[]>()
      .default([]),
    // True marks the canonical demo workspace: shows the demo banner and the
    // Settings "Reset demo" button. Set when DEMO_SAMPLE_DATA_ENABLED is on.
    isDemo: boolean("is_demo").notNull().default(false),
    // Whether the business is VAT registered and reclaims VAT on purchases.
    // null = not set, reports detect it from issued invoices.
    vatRegistered: boolean("vat_registered"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [...organisationPolicies(table.id)],
);

export type Organisation = typeof organisations.$inferSelect;
export type NewOrganisation = typeof organisations.$inferInsert;
