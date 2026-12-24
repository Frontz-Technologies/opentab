import {
  check,
  char,
  foreignKey,
  index,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { contacts } from "./contacts";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/** One external identifier of a contact, e.g. a VAT number. */
export const contactIdentifiers = pgTable(
  "contact_identifier",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull(),
    scheme: varchar("scheme", { length: 40 }).notNull(),
    value: varchar("value", { length: 50 }).notNull(),
    countryCode: char("country_code", { length: 2 }),
    authority: varchar("authority", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("contact_identifier_org_id_id_idx").on(t.orgId, t.id),
    foreignKey({
      name: "contact_identifier_contact_fk",
      columns: [t.orgId, t.contactId],
      foreignColumns: [contacts.orgId, contacts.id],
    }).onDelete("cascade"),
    uniqueIndex("contact_identifier_unique_idx").on(t.contactId, t.scheme),
    index("contact_identifier_contact_idx").on(t.orgId, t.contactId),
    index("contact_identifier_lookup_idx").on(t.orgId, t.scheme, t.value),
    check(
      "contact_identifier_scheme_valid",
      sql`${t.scheme} ~ '^(vat|tin|icd:[0-9]{4}|[a-z]{2}:[a-z_]{2,20})$'`,
    ),
    check("contact_identifier_value_not_blank", sql`btrim(${t.value}) <> ''`),
    check(
      "contact_identifier_country_valid",
      sql`${t.countryCode} IS NULL OR ${t.countryCode} ~ '^[A-Z]{2}$'`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type ContactIdentifier = typeof contactIdentifiers.$inferSelect;
export type NewContactIdentifier = typeof contactIdentifiers.$inferInsert;
