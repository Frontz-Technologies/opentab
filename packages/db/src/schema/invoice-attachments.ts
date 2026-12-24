import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { invoices } from "./invoices";
import { parentIsolation } from "./tenancy";
import { inboundDocuments } from "./country-integrations";

export const invoiceAttachments = pgTable(
  "invoice_attachment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    inboundDocumentId: uuid("inbound_document_id").references(
      () => inboundDocuments.id,
      { onDelete: "set null" },
    ),
    filePath: text("file_path").notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    fileSize: integer("file_size").notNull(),
    fileHash: varchar("file_hash", { length: 64 }).notNull(),
    // original = the source document; manual = added by a user
    provenance: varchar("provenance", { length: 20 })
      .notNull()
      .default("manual"),
    uploadedAt: timestamp("uploaded_at").notNull().defaultNow(),
  },
  (table) => [
    index("invoice_attachment_invoice_id_idx").on(table.invoiceId),
    index("invoice_attachment_hash_idx").on(table.fileHash),
    parentIsolation(invoices, invoices.id, table.invoiceId),
  ],
);

export type InvoiceAttachment = typeof invoiceAttachments.$inferSelect;
export type NewInvoiceAttachment = typeof invoiceAttachments.$inferInsert;
