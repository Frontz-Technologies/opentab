import {
  check,
  char,
  date,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { contacts } from "./contacts";
import { documents } from "./documents";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/** Money received or paid, in one direction, on one date. */
export const payments = pgTable(
  "payment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    direction: text("direction").notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull(),
    exchangeRate: numeric("exchange_rate", {
      precision: 18,
      scale: 8,
    }).notNull(),
    meansCode: varchar("means_code", { length: 3 }),
    reference: varchar("reference", { length: 140 }),
    contactId: uuid("contact_id"),
    notes: text("notes"),
    /** `manual`: a person says it was paid. `record` (the tax authority's) and `file` (proof read in a file): automatic. */
    origin: text("origin").notNull(),
    /** The words of the file that show it was paid. */
    proof: varchar("proof", { length: 200 }),
    /** The document an automatic payment was made for: at most one in its whole life, void rows counted. */
    autoDocumentId: uuid("auto_document_id"),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("payment_org_id_id_unique").on(t.orgId, t.id),
    foreignKey({
      name: "payment_contact_fk",
      columns: [t.orgId, t.contactId],
      foreignColumns: [contacts.orgId, contacts.id],
    }).onDelete("set null"),
    index("payment_org_contact_idx").on(t.orgId, t.contactId),
    index("payment_org_paid_on_idx").on(t.orgId, t.paidOn),
    check("payment_direction_valid", sql`${t.direction} in ('in','out')`),
    check(
      "payment_amount_positive",
      sql`${t.amount} > 0 AND ${t.amount} <> 'NaN'`,
    ),
    check(
      "payment_exchange_rate_positive",
      sql`${t.exchangeRate} > 0 AND ${t.exchangeRate} <> 'NaN'`,
    ),
    check("payment_currency_valid", sql`${t.currencyCode} ~ '^[A-Z]{3}$'`),
    check(
      "payment_means_code_not_blank",
      sql`${t.meansCode} IS NULL OR btrim(${t.meansCode}) <> ''`,
    ),
    check(
      "payment_reference_not_blank",
      sql`${t.reference} IS NULL OR btrim(${t.reference}) <> ''`,
    ),
    foreignKey({
      name: "payment_auto_document_fk",
      columns: [t.orgId, t.autoDocumentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("restrict"),
    uniqueIndex("payment_auto_document_idx").on(t.orgId, t.autoDocumentId),
    check(
      "payment_origin_valid",
      sql`${t.origin} in ('manual','record','file')`,
    ),
    check(
      "payment_auto_document",
      sql`(${t.origin} = 'manual') = (${t.autoDocumentId} IS NULL)`,
    ),
    check(
      "payment_proof",
      sql`(${t.origin} = 'file') = (${t.proof} IS NOT NULL) AND (${t.proof} IS NULL OR btrim(${t.proof}) <> '')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;

/** Share of one payment applied to one document. */
export const paymentAllocations = pgTable(
  "payment_allocation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    paymentId: uuid("payment_id").notNull(),
    documentId: uuid("document_id").notNull(),
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  },
  (t) => [
    uniqueIndex("payment_allocation_org_id_id_idx").on(t.orgId, t.id),
    foreignKey({
      name: "payment_allocation_payment_fk",
      columns: [t.orgId, t.paymentId],
      foreignColumns: [payments.orgId, payments.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "payment_allocation_document_fk",
      columns: [t.orgId, t.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("restrict"),
    uniqueIndex("payment_allocation_unique_idx").on(t.paymentId, t.documentId),
    index("payment_allocation_payment_idx").on(t.orgId, t.paymentId),
    index("payment_allocation_document_idx").on(t.orgId, t.documentId),
    check(
      "payment_allocation_amount_positive",
      sql`${t.amount} > 0 AND ${t.amount} <> 'NaN'`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type PaymentAllocation = typeof paymentAllocations.$inferSelect;
export type NewPaymentAllocation = typeof paymentAllocations.$inferInsert;
