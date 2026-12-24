import {
  check,
  char,
  foreignKey,
  index,
  integer,
  jsonb,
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
import { documents } from "./documents";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

/** One stored binary object, one row per content hash and organisation. */
export const files = pgTable(
  "file",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    storageKey: text("storage_key").notNull(),
    sha256: char("sha256", { length: 64 }).notNull(),
    mimeType: varchar("mime_type", { length: 100 }).notNull(),
    size: integer("size").notNull(),
    originalName: varchar("original_name", { length: 255 }).notNull(),
    extractionState: varchar("extraction_state", { length: 20 }),
    extractedData: jsonb("extracted_data"),
    aiConfidence: numeric("ai_confidence", { precision: 3, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("file_org_id_id_unique").on(t.orgId, t.id),
    uniqueIndex("file_storage_key_idx").on(t.storageKey),
    uniqueIndex("file_org_sha256_idx").on(t.orgId, t.sha256),
    index("file_org_idx").on(t.orgId),
    check("file_sha256_valid", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check(
      "file_text_not_blank",
      sql`btrim(${t.storageKey}) <> '' AND btrim(${t.mimeType}) <> '' AND btrim(${t.originalName}) <> ''`,
    ),
    check("file_size_nonneg", sql`${t.size} >= 0`),
    check(
      "file_ai_confidence_range",
      sql`${t.aiConfidence} IS NULL OR (${t.aiConfidence} >= 0 AND ${t.aiConfidence} <= 1)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type StoredFile = typeof files.$inferSelect;
export type NewStoredFile = typeof files.$inferInsert;

/** A file attached to a document, with how it got there. */
export const documentAttachments = pgTable(
  "document_attachment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull(),
    fileId: uuid("file_id").notNull(),
    provenance: varchar("provenance", { length: 20 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("document_attachment_org_id_id_idx").on(t.orgId, t.id),
    foreignKey({
      name: "document_attachment_document_fk",
      columns: [t.orgId, t.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "document_attachment_file_fk",
      columns: [t.orgId, t.fileId],
      foreignColumns: [files.orgId, files.id],
    }).onDelete("restrict"),
    uniqueIndex("document_attachment_unique_idx").on(t.documentId, t.fileId),
    index("document_attachment_document_idx").on(t.orgId, t.documentId),
    index("document_attachment_file_idx").on(t.orgId, t.fileId),
    check(
      "document_attachment_provenance_valid",
      sql`${t.provenance} in ('manual','original','fetched')`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type DocumentAttachment = typeof documentAttachments.$inferSelect;
export type NewDocumentAttachment = typeof documentAttachments.$inferInsert;
