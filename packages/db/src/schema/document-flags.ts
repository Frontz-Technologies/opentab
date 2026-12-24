import {
  pgTable,
  uuid,
  varchar,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { invoices } from "./invoices";
import { expenses } from "./expenses";
import { creditNotes } from "./credit-notes";
import { inboundDocuments } from "./country-integrations";
import { documents } from "./documents";
import { orgIsolation } from "./tenancy";

export const DOCUMENT_FLAG_KIND = {
  POSSIBLE_DUPLICATE: "possible_duplicate",
  AMOUNT_MISMATCH: "amount_mismatch",
  CANCELLED_IN_SOURCE: "cancelled_in_source",
  NUMBER_CONFLICT: "number_conflict",
  VAT_ZERO_CONFIRMED: "vat_zero_confirmed",
  // A source record that does not reconcile: a person decides (the reason is on the row).
  SOURCE_REVIEW: "source_review",
  // A new draft looks like an expense the user already has (expenseId = the draft, relatedExpenseId = the older one).
  SUGGESTED_MATCH: "suggested_match",
} as const;

export const DOCUMENT_FLAG_STATUS = {
  OPEN: "open",
  RESOLVED: "resolved",
  DISMISSED: "dismissed",
} as const;

export const documentFlags = pgTable(
  "document_flag",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 50 }).notNull(),
    invoiceId: uuid("invoice_id").references(() => invoices.id, {
      onDelete: "cascade",
    }),
    expenseId: uuid("expense_id").references(() => expenses.id, {
      onDelete: "cascade",
    }),
    /** `suggested_match` only: the older expense the draft may be. */
    relatedExpenseId: uuid("related_expense_id").references(() => expenses.id, {
      onDelete: "cascade",
    }),
    creditNoteId: uuid("credit_note_id").references(() => creditNotes.id, {
      onDelete: "cascade",
    }),
    inboundDocumentId: uuid("inbound_document_id").references(
      () => inboundDocuments.id,
      { onDelete: "cascade" },
    ),
    // Bridge to the document model. These stay; #817 F3 drops the four old id columns beside them.
    documentId: uuid("document_id"),
    relatedDocumentId: uuid("related_document_id"),
    detailJson: jsonb("detail_json"),
    status: varchar("status", { length: 20 })
      .notNull()
      .default(DOCUMENT_FLAG_STATUS.OPEN),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "document_flag_document_fk",
      columns: [table.orgId, table.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "document_flag_related_document_fk",
      columns: [table.orgId, table.relatedDocumentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    index("document_flag_document_idx").on(table.orgId, table.documentId),
    index("document_flag_related_document_idx").on(
      table.orgId,
      table.relatedDocumentId,
    ),
    index("document_flag_org_status_idx").on(table.orgId, table.status),
    // One open card of a kind per record.
    uniqueIndex("document_flag_open_kind_idx")
      .on(table.orgId, table.inboundDocumentId, table.kind)
      .where(sql`${table.status} = 'open'`),
    orgIsolation(table.orgId),
  ],
);

export type DocumentFlag = typeof documentFlags.$inferSelect;
export type NewDocumentFlag = typeof documentFlags.$inferInsert;
