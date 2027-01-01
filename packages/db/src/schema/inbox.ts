import {
  boolean,
  char,
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  numeric,
  timestamp,
  unique,
  jsonb,
  date,
  index,
  uniqueIndex,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { documents } from "./documents";
import { files } from "./files";
import { oneOf } from "./one-of";
import { orgIsolation } from "./tenancy";

/** `ignore_reason` of a mailed file the model judged not to be an invoice. */
export const NOT_INVOICE_REASON = "not_invoice";

export const INBOX_ITEM_STATUS = {
  UNMATCHED: 1,
  MATCHED: 2,
  IGNORED: 3,
} as const;

/** Why building a document from a stored record last failed; the codes the inbox explains. */
export const INBOX_BUILD_FAILURE_CODES = [
  "period_closed",
  "exemption_reason_required",
  "kept_back_exceeds_total",
  "currency_not_eur",
  "org_currency_not_eur",
  "number_conflict",
  "totals_mismatch",
  "vat_without_rate",
  "supplier_required",
  "too_many_decimals",
] as const;
export type InboxBuildFailure = (typeof INBOX_BUILD_FAILURE_CODES)[number];

export const INBOX_ITEM_PDF_STATE = {
  PENDING: "pending",
  FETCHED: "fetched",
  UNAVAILABLE: "unavailable",
  BLOCKED: "blocked",
  FAILED: "failed",
  SKIPPED: "skipped",
  /** The record came without a download link. */
  NO_LINK: "no_link",
} as const;

export type InboxItemPdfState =
  (typeof INBOX_ITEM_PDF_STATE)[keyof typeof INBOX_ITEM_PDF_STATE];

export const INBOX_ITEM_SOURCE = {
  MYDATA_RECEIVED: "mydata_received",
  MYDATA_TRANSMITTED: "mydata_transmitted",
  MAILBOX: "mailbox",
} as const;

export type InboxItemSource =
  (typeof INBOX_ITEM_SOURCE)[keyof typeof INBOX_ITEM_SOURCE];

/**
 * The integration that sends the records of each source; null for a mailed
 * file. Typed by source: a new one does not compile without its entry.
 */
export const INBOX_SOURCE_INTEGRATION: Record<InboxItemSource, string | null> =
  {
    [INBOX_ITEM_SOURCE.MYDATA_RECEIVED]: "mydata",
    [INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED]: "mydata",
    [INBOX_ITEM_SOURCE.MAILBOX]: null,
  };

/** Which side of the business a source record is on. */
export const INBOX_ITEM_DIRECTION = {
  /** The business is the buyer: received documents, mail, and a supplier's issuer record. */
  PURCHASE: "purchase",
  /** The business is the seller. */
  SALE: "sale",
} as const;

export type InboxItemDirection =
  (typeof INBOX_ITEM_DIRECTION)[keyof typeof INBOX_ITEM_DIRECTION];

export const INBOX_ITEM_LINK_METHOD = {
  MARK: "mark",
  /** Linked because the tax office's unique id of the document is already booked. */
  UID: "uid",
  VAT_NUMBER_AMOUNT: "vat_number_amount",
  NEW: "new",
  MANUAL: "manual",
  /** A draft made by hand from an unread file: its amount is typed, so it stays editable. */
  ENTERED: "entered",
} as const;

export type InboxItemLinkMethod =
  (typeof INBOX_ITEM_LINK_METHOD)[keyof typeof INBOX_ITEM_LINK_METHOD];

/** Why a credit note cannot be built, as far as its record shows. */
export const INBOX_CREDIT_PARK_REASON = {
  CURRENCY: "currency",
  TOTALS: "totals",
} as const;

export type InboxCreditParkReason =
  (typeof INBOX_CREDIT_PARK_REASON)[keyof typeof INBOX_CREDIT_PARK_REASON];

export type InboxItemKind =
  "invoice" | "credit_note" | "bill" | "supplier_credit";

export const inboxItems = pgTable(
  "inbox_item",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    /** The kind of document this item becomes. */
    kind: varchar("kind", { length: 20 }).$type<InboxItemKind>().notNull(),
    /** The source says it is a receipt: proof of a payment made. */
    isReceipt: boolean("is_receipt").notNull().default(false),
    counterpartyTaxId: varchar("counterparty_tax_id", { length: 50 }),
    counterpartyName: varchar("counterparty_name", { length: 255 }),
    // ISO 3166-1 alpha-2 as the source states it; null when it does not.
    counterpartyCountry: char("counterparty_country", { length: 2 }),
    amount: numeric("amount", { precision: 15, scale: 2 }),
    // Total as printed on the source record: display and audit, never matching.
    // Null means not stated (mailbox rows keep their printed total in `amount`).
    sourceGrossAmount: numeric("source_gross_amount", {
      precision: 15,
      scale: 2,
    }),
    // Unsigned self-assessed VAT in `currency`; sign comes from `kind`. Null
    // means not stated, not "no reverse charge": a zero-VAT 14.3/14.4 still
    // self-assesses.

    selfAssessedVat: numeric("self_assessed_vat", { precision: 15, scale: 2 }),
    // Unsigned booked VAT in `currency`; null means not stated, not zero. A
    // link requires the expense's or invoice's VAT to match.
    bookedVat: numeric("booked_vat", { precision: 15, scale: 2 }),
    // Why the record needs a person instead of a match; null when `amount`
    // is comparable.
    reviewReason: varchar("review_reason", { length: 40 }),
    currency: varchar("currency", { length: 3 }),
    issueDate: date("issue_date"),
    // MARK, or "<message-id>#<sha256>" for mailbox documents
    externalRef: varchar("external_ref", { length: 255 }),
    // The tax authority's own UID string for the document, kept as sent and
    // never computed. Null when the source has none (mail).
    sourceUid: varchar("source_uid", { length: 100 }),
    // Withheld part of the total as stated on the record, unsigned. "0.00" when
    // nothing is withheld; null only for sources without the field (mail).
    withheldAmount: numeric("withheld_amount", { precision: 15, scale: 2 }),
    // Number as the source states it, without its series. `documentNumber`
    // joins series and number.
    bareNumber: varchar("bare_number", { length: 100 }),
    // Purchase or sale. No default: every writer states it. Mail rows are purchases.
    direction: varchar("direction", { length: 10 })
      .$type<InboxItemDirection>()
      .notNull(),
    // As printed on the document, and the same value normalised for matching
    // (see normalizeDocumentNumber in lib/books).
    documentNumber: varchar("document_number", { length: 100 }),
    documentNumberNormalized: varchar("document_number_normalized", {
      length: 100,
    }),
    rawPayloadJson: jsonb("raw_payload_json"),
    source: varchar("source", { length: 30 })
      .$type<InboxItemSource>()
      .notNull(),
    /** The file of the record; its bytes are there while `file.stored_at` is set. */
    fileId: uuid("file_id"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    // PDF retrieval from the provider link in the raw payload (lib/document-fetch).
    // Null state: not looked at yet.
    pdfState: varchar("pdf_state", { length: 20 }).$type<InboxItemPdfState>(),
    pdfReason: varchar("pdf_reason", { length: 40 }),
    pdfAttempts: integer("pdf_attempts").notNull().default(0),
    pdfNextAttemptAt: timestamp("pdf_next_attempt_at", { withTimezone: true }),
    // sha256 of the link and the host only: the link itself can act as a token
    pdfUrlHash: varchar("pdf_url_hash", { length: 64 }),
    pdfHost: varchar("pdf_host", { length: 255 }),
    linkMethod: varchar("link_method", {
      length: 30,
    }).$type<InboxItemLinkMethod>(),
    ignoreReason: text("ignore_reason"),
    // What the source's mapper reads from the payload. Null: not stated.
    paidOnSpot: boolean("paid_on_spot"),
    creditParkReason: varchar("credit_park_reason", {
      length: 10,
    }).$type<InboxCreditParkReason>(),
    // Intake states that no bill or invoice is drafted from this row by itself.
    manualOnly: boolean("manual_only").notNull().default(false),
    // No settle has decided this row yet; a refresh of its figures sets it again.
    toBeSettled: boolean("to_be_settled").notNull().default(true),
    // Last code of a failed build from this row; cleared when the row is linked or ignored.
    buildFailure: varchar("build_failure", {
      length: 40,
    }).$type<InboxBuildFailure>(),
    status: integer("status").notNull().default(INBOX_ITEM_STATUS.UNMATCHED),
    documentId: uuid("document_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("inbox_item_org_id_id_unique").on(table.orgId, table.id),
    foreignKey({
      name: "inbox_item_document_fk",
      columns: [table.orgId, table.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }),
    index("inbox_item_document_idx").on(table.orgId, table.documentId),
    index("inbox_item_org_status_idx").on(table.orgId, table.status),
    index("inbox_item_external_ref_idx").on(table.orgId, table.externalRef),
    uniqueIndex("inbox_item_org_source_ref_idx").on(
      table.orgId,
      table.source,
      table.externalRef,
    ),
    index("inbox_item_file_idx").on(table.orgId, table.fileId),
    foreignKey({
      name: "inbox_item_file_fk",
      columns: [table.orgId, table.fileId],
      foreignColumns: [files.orgId, files.id],
    }),
    index("inbox_item_pdf_state_idx").on(
      table.pdfState,
      table.pdfNextAttemptAt,
    ),
    check(
      "inbox_item_direction_check",
      oneOf(table.direction, INBOX_ITEM_DIRECTION),
    ),
    check("inbox_item_source_check", oneOf(table.source, INBOX_ITEM_SOURCE)),
    check(
      "inbox_item_credit_park_reason_check",
      oneOf(table.creditParkReason, INBOX_CREDIT_PARK_REASON),
    ),
    check(
      "inbox_item_pdf_state_check",
      oneOf(table.pdfState, INBOX_ITEM_PDF_STATE),
    ),
    check(
      "inbox_item_link_method_check",
      oneOf(table.linkMethod, INBOX_ITEM_LINK_METHOD),
    ),
    check(
      "inbox_item_kind_check",
      sql`(${table.direction} = 'purchase' AND ${table.kind} IN ('bill', 'supplier_credit')) OR (${table.direction} = 'sale' AND ${table.kind} IN ('invoice', 'credit_note'))`,
    ),
    // Unmatched has no document and matched has one; ignored may keep it.
    check(
      "inbox_item_status_check",
      sql`(${table.status} = 1 AND ${table.documentId} IS NULL) OR (${table.status} = 2 AND ${table.documentId} IS NOT NULL) OR ${table.status} = 3`,
    ),
    check(
      "inbox_item_receipt_check",
      sql`NOT ${table.isReceipt} OR ${table.kind} IN ('bill', 'invoice')`,
    ),
    orgIsolation(table.orgId),
  ],
);

export type InboxItem = typeof inboxItems.$inferSelect;
export type NewInboxItem = typeof inboxItems.$inferInsert;
