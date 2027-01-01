import {
  pgTable,
  uuid,
  varchar,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { inboxItems } from "./inbox";
import { documents } from "./documents";
import { oneOf } from "./one-of";
import { orgIsolation } from "./tenancy";

export const DOCUMENT_FLAG_KIND = {
  POSSIBLE_DUPLICATE: "possible_duplicate",
  AMOUNT_MISMATCH: "amount_mismatch",
  CANCELLED_IN_SOURCE: "cancelled_in_source",
  NUMBER_CONFLICT: "number_conflict",
  VAT_ZERO_CONFIRMED: "vat_zero_confirmed",
  // A source record that does not reconcile: a person decides (the reason is on the row).
  SOURCE_REVIEW: "source_review",
  // A new draft looks like a bill the user already has (documentId = the draft, relatedDocumentId = the older one).
  SUGGESTED_MATCH: "suggested_match",
  // A bill paid by a file's proof got a later copy that speaks against it (documentId = the bill).
  PAYMENT_DOUBTED: "payment_doubted",
  // A bill like one a person cancelled came in again (documentId = the new bill).
  LIKE_CANCELLED: "like_cancelled",
} as const;

export const DOCUMENT_FLAG_STATUS = {
  OPEN: "open",
  RESOLVED: "resolved",
  DISMISSED: "dismissed",
} as const;

export type DocumentFlagKind =
  (typeof DOCUMENT_FLAG_KIND)[keyof typeof DOCUMENT_FLAG_KIND];
export type DocumentFlagStatus =
  (typeof DOCUMENT_FLAG_STATUS)[keyof typeof DOCUMENT_FLAG_STATUS];

export const documentFlags = pgTable(
  "document_flag",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 50 }).$type<DocumentFlagKind>().notNull(),
    inboxItemId: uuid("inbox_item_id"),
    documentId: uuid("document_id"),
    /** `suggested_match` only: the older bill the draft may be. */
    relatedDocumentId: uuid("related_document_id"),
    detailJson: jsonb("detail_json"),
    status: varchar("status", { length: 20 })
      .$type<DocumentFlagStatus>()
      .notNull()
      .default(DOCUMENT_FLAG_STATUS.OPEN),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "document_flag_inbox_item_fk",
      columns: [table.orgId, table.inboxItemId],
      foreignColumns: [inboxItems.orgId, inboxItems.id],
    }).onDelete("cascade"),
    index("document_flag_inbox_item_idx").on(table.orgId, table.inboxItemId),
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
      .on(table.orgId, table.inboxItemId, table.kind)
      .where(sql`${table.status} = 'open'`),
    check("document_flag_kind_check", oneOf(table.kind, DOCUMENT_FLAG_KIND)),
    check(
      "document_flag_status_check",
      oneOf(table.status, DOCUMENT_FLAG_STATUS),
    ),
    check(
      "document_flag_subject_check",
      sql`${table.inboxItemId} IS NOT NULL OR ${table.documentId} IS NOT NULL`,
    ),
    orgIsolation(table.orgId),
  ],
);

export type DocumentFlag = typeof documentFlags.$inferSelect;
export type NewDocumentFlag = typeof documentFlags.$inferInsert;
