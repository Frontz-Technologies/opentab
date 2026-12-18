import {
  pgTable,
  uuid,
  varchar,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { organisations } from "./organisations";
import { invoices } from "./invoices";
import { expenses } from "./expenses";
import { creditNotes } from "./credit-notes";
import { inboundDocuments } from "./country-integrations";

export const DOCUMENT_FLAG_KIND = {
  POSSIBLE_DUPLICATE: "possible_duplicate",
  AMOUNT_MISMATCH: "amount_mismatch",
  CANCELLED_IN_SOURCE: "cancelled_in_source",
  NUMBER_CONFLICT: "number_conflict",
  VAT_ZERO_CONFIRMED: "vat_zero_confirmed",
  // A source record that does not reconcile: a person decides (the reason is on the row).
  SOURCE_REVIEW: "source_review",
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
    creditNoteId: uuid("credit_note_id").references(() => creditNotes.id, {
      onDelete: "cascade",
    }),
    inboundDocumentId: uuid("inbound_document_id").references(
      () => inboundDocuments.id,
      { onDelete: "cascade" },
    ),
    detailJson: jsonb("detail_json"),
    status: varchar("status", { length: 20 })
      .notNull()
      .default(DOCUMENT_FLAG_STATUS.OPEN),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("document_flag_org_status_idx").on(table.orgId, table.status),
  ],
);

export type DocumentFlag = typeof documentFlags.$inferSelect;
export type NewDocumentFlag = typeof documentFlags.$inferInsert;
