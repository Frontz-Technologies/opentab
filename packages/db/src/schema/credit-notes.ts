import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  numeric,
  timestamp,
  date,
  boolean,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { contacts } from "./contacts";
import { invoices } from "./invoices";
import { orgIsolation, parentIsolation } from "./tenancy";

export const CREDIT_NOTE_STATUS = {
  DRAFT: 1,
  PUBLISHED: 2,
  SENT: 3,
  CANCELLED: 4,
} as const;

export const CREDIT_NOTE_REASON = {
  RETURN: "return",
  CORRECTION: "correction",
  DISCOUNT: "discount",
  OTHER: "other",
} as const;

export const creditNotes = pgTable(
  "credit_note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    // Nullable: drafts hold no number; assigned on publish/send.
    creditNoteNumber: varchar("credit_note_number", { length: 50 }),
    // Original invoice this credits against. Nullable — standalone credits exist.
    invoiceId: uuid("invoice_id").references(() => invoices.id, {
      onDelete: "set null",
    }),
    status: integer("status").notNull().default(CREDIT_NOTE_STATUS.DRAFT),
    issueDate: date("issue_date").notNull(),
    currencyCode: varchar("currency_code", { length: 3 })
      .notNull()
      .default("EUR"),
    exchangeRate: numeric("exchange_rate", { precision: 12, scale: 6 })
      .notNull()
      .default("1.000000"),
    subtotal: numeric("subtotal", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    taxAmount: numeric("tax_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    total: numeric("total", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    usesInclusiveTax: boolean("uses_inclusive_tax").notNull().default(false),
    contactName: varchar("contact_name", { length: 255 }).notNull(),
    contactEmail: varchar("contact_email", { length: 255 }),
    contactVatNumber: varchar("contact_vat_number", { length: 50 }),
    contactAddress: text("contact_address"),
    reason: text("reason").notNull(),
    reasonNote: text("reason_note"),
    notes: text("notes"),
    terms: text("terms"),
    sentAt: timestamp("sent_at"),
    // origin: opentab = issued here; external = read-only copy synced from the
    // tax authority. External notes are never numbered, sent, cancelled or
    // submitted here.
    origin: varchar("origin", { length: 20 }).notNull().default("opentab"),
    // Per-org dedup key for CSV imports and synced credit notes. Null
    // for any other credit note; partial unique index below.
    importIdempotencyKey: varchar("import_idempotency_key", { length: 64 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("credit_note_org_id_idx").on(t.orgId),
    index("credit_note_org_status_idx").on(t.orgId, t.status),
    index("credit_note_invoice_id_idx").on(t.invoiceId),
    // A cancelled copy from the tax authority gives up its number, so a
    // reissue under the same number can be built.
    uniqueIndex("credit_note_org_number_idx")
      .on(t.orgId, t.creditNoteNumber)
      .where(
        sql`NOT (${t.origin} = 'external' AND ${t.status} = ${sql.raw(String(CREDIT_NOTE_STATUS.CANCELLED))})`,
      ),
    uniqueIndex("credit_note_import_idempotency_idx")
      .on(t.orgId, t.importIdempotencyKey)
      .where(sql`${t.importIdempotencyKey} IS NOT NULL`),
    orgIsolation(t.orgId),
  ],
);

export const creditNoteItems = pgTable(
  "credit_note_item",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creditNoteId: uuid("credit_note_id")
      .notNull()
      .references(() => creditNotes.id, { onDelete: "cascade" }),
    productId: uuid("product_id"),
    sortOrder: integer("sort_order").notNull().default(0),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    quantity: numeric("quantity", { precision: 12, scale: 4 })
      .notNull()
      .default("1"),
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    unit: varchar("unit", { length: 50 }),
    taxCategory: varchar("tax_category", { length: 50 })
      .notNull()
      .default("standard"),
    taxRate: numeric("tax_rate", { precision: 5, scale: 2 })
      .notNull()
      .default("0.00"),
    taxAmount: numeric("tax_amount", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    lineTotal: numeric("line_total", { precision: 12, scale: 2 })
      .notNull()
      .default("0.00"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("credit_note_item_cn_id_idx").on(t.creditNoteId),
    parentIsolation(creditNotes, creditNotes.id, t.creditNoteId),
  ],
);

export type CreditNote = typeof creditNotes.$inferSelect;
export type NewCreditNote = typeof creditNotes.$inferInsert;
export type CreditNoteItem = typeof creditNoteItems.$inferSelect;
export type NewCreditNoteItem = typeof creditNoteItems.$inferInsert;
