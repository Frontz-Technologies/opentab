import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  numeric,
  timestamp,
  jsonb,
  date,
  index,
  uniqueIndex,
  check,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { organisations } from "./organisations";
import { invoices } from "./invoices";
import { expenses } from "./expenses";
import { creditNotes } from "./credit-notes";
import { documents } from "./documents";
import { orgIsolation } from "./tenancy";

export const COUNTRY_INTEGRATION_SUBMISSION_STATUS = {
  PENDING: 1,
  SUBMITTED: 2,
  CONFIRMED: 3,
  FAILED: 4,
  RETRY_SCHEDULED: 5,
  FAILED_PERMANENT: 6,
  CANCELLED: 7,
  // A cancel call is running (or its answer was lost): one cancel at a time per copy.
  CANCELLING: 8,
  // A person says the document is there and gave its MARK; no lookup confirmed it. Never read as CONFIRMED.
  STATED: 9,
} as const;

export const INBOUND_DOCUMENT_STATUS = {
  UNMATCHED: 1,
  MATCHED: 2,
  IGNORED: 3,
  CONFIRMED: 4,
} as const;

/** Why building a document from a stored record last failed; the codes the inbox explains. */
export const INBOUND_BUILD_FAILURE_CODES = [
  "period_closed",
  "exemption_reason_required",
  "kept_back_exceeds_total",
  "currency_not_eur",
  "org_currency_not_eur",
  "number_conflict",
  "totals_mismatch",
] as const;
export type InboundBuildFailure = (typeof INBOUND_BUILD_FAILURE_CODES)[number];

export const INBOUND_DOCUMENT_PDF_STATE = {
  PENDING: "pending",
  FETCHED: "fetched",
  UNAVAILABLE: "unavailable",
  BLOCKED: "blocked",
  FAILED: "failed",
  SKIPPED: "skipped",
} as const;

export const INBOUND_DOCUMENT_SOURCE = {
  MYDATA_RECEIVED: "mydata_received",
  MYDATA_TRANSMITTED: "mydata_transmitted",
  MAILBOX: "mailbox",
} as const;

/** Which side of the business a source record is on. */
export const INBOUND_DOCUMENT_DIRECTION = {
  /** The business is the buyer: received documents, mail, and a supplier's issuer record. */
  PURCHASE: "purchase",
  /** The business is the seller. */
  SALE: "sale",
} as const;

export type InboundDocumentDirection =
  (typeof INBOUND_DOCUMENT_DIRECTION)[keyof typeof INBOUND_DOCUMENT_DIRECTION];

export const INBOUND_DOCUMENT_LINK_METHOD = {
  MARK: "mark",
  /** Linked because the tax office's unique id of the document is already booked. */
  UID: "uid",
  VAT_NUMBER_AMOUNT: "vat_number_amount",
  NEW: "new",
  MANUAL: "manual",
  /** A draft made by hand from an unread file: its amount is typed, so it stays editable. */
  ENTERED: "entered",
} as const;

export const countryIntegrationCredentials = pgTable(
  "country_integration_credential",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    kind: varchar("kind", { length: 50 }).notNull(),
    configJson: jsonb("config_json").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    lastValidatedAt: timestamp("last_validated_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("country_integration_credential_org_kind_idx").on(
      table.orgId,
      table.countryCode,
      table.kind,
    ),
    orgIsolation(table.orgId),
  ],
);

export const countryIntegrationSubmissions = pgTable(
  "country_integration_submission",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    kind: varchar("kind", { length: 50 }).notNull(),
    invoiceId: uuid("invoice_id").references(() => invoices.id, {
      onDelete: "cascade",
    }),
    creditNoteId: uuid("credit_note_id").references(() => creditNotes.id, {
      onDelete: "cascade",
    }),
    // Bridge to the document model. This stays; #817 F3 drops invoice_id and credit_note_id beside it.
    documentId: uuid("document_id"),
    status: integer("status")
      .notNull()
      .default(COUNTRY_INTEGRATION_SUBMISSION_STATUS.PENDING),
    externalId: varchar("external_id", { length: 100 }),
    qrUrl: text("qr_url"),
    requestJson: jsonb("request_json"),
    responseJson: jsonb("response_json"),
    errorCode: varchar("error_code", { length: 50 }),
    errorMessage: text("error_message"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextRetryAt: timestamp("next_retry_at"),
    submittedAt: timestamp("submitted_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("country_integration_submission_org_status_idx").on(
      table.orgId,
      table.status,
    ),
    foreignKey({
      name: "country_integration_submission_document_fk",
      columns: [table.orgId, table.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    index("country_integration_submission_document_idx").on(
      table.orgId,
      table.documentId,
    ),
    index("country_integration_submission_invoice_idx").on(table.invoiceId),
    index("country_integration_submission_credit_note_idx").on(
      table.creditNoteId,
    ),
    index("country_integration_submission_kind_status_idx").on(
      table.kind,
      table.status,
    ),
    index("country_integration_submission_external_id_idx").on(
      table.externalId,
    ),
    orgIsolation(table.orgId),
  ],
);

export const inboundDocuments = pgTable(
  "inbound_document",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    kind: varchar("kind", { length: 50 }).notNull(),
    counterpartyTaxId: varchar("counterparty_tax_id", { length: 50 }),
    counterpartyName: varchar("counterparty_name", { length: 255 }),
    amount: numeric("amount", { precision: 12, scale: 2 }),
    // Total as printed on the source record: display and audit, never matching.
    // Null means not stated (mailbox rows keep their printed total in `amount`).
    sourceGrossAmount: numeric("source_gross_amount", {
      precision: 12,
      scale: 2,
    }),
    // Unsigned self-assessed VAT in `currency`; sign comes from `kind`. Null
    // means not stated, not "no reverse charge": a zero-VAT 14.3/14.4 still
    // self-assesses.

    selfAssessedVat: numeric("self_assessed_vat", { precision: 12, scale: 2 }),
    // Unsigned booked VAT in `currency`; null means not stated, not zero. A
    // link requires the expense's or invoice's VAT to match.
    bookedVat: numeric("booked_vat", { precision: 12, scale: 2 }),
    // Why the record needs a person instead of a match; null when `amount`
    // is comparable.
    reviewReason: varchar("review_reason", { length: 40 }),
    currency: varchar("currency", { length: 3 }),
    issueDate: date("issue_date"),
    // MARK, or "<message-id>#<sha256>" for mailbox documents
    externalRef: varchar("external_ref", { length: 255 }),
    // The tax authority's own UID string for the document, kept as sent and
    // never computed. Null when the source has none (mail, older rows).
    sourceUid: varchar("source_uid", { length: 100 }),
    // Withheld part of the total as stated on the record, unsigned. "0.00" when
    // nothing is withheld; null only for sources without the field (mail).
    withheldAmount: numeric("withheld_amount", { precision: 12, scale: 2 }),
    // Number as the source states it, without its series. `documentNumber`
    // joins series and number.
    bareNumber: varchar("bare_number", { length: 100 }),
    // Purchase or sale. No default: every writer states it. Mail rows are purchases.
    direction: varchar("direction", { length: 10 })
      .$type<InboundDocumentDirection>()
      .notNull(),
    // As printed on the document, and the same value normalised for matching
    // (see normalizeDocumentNumber in lib/documents).
    documentNumber: varchar("document_number", { length: 100 }),
    documentNumberNormalized: varchar("document_number_normalized", {
      length: 100,
    }),
    rawPayloadJson: jsonb("raw_payload_json"),
    source: varchar("source", { length: 30 })
      .notNull()
      .default(INBOUND_DOCUMENT_SOURCE.MYDATA_RECEIVED),
    contentSha256: varchar("content_sha256", { length: 64 }),
    filePath: text("file_path"),
    fileName: varchar("file_name", { length: 255 }),
    mimeType: varchar("mime_type", { length: 100 }),
    fileSize: integer("file_size"),
    fetchedAt: timestamp("fetched_at"),
    // PDF retrieval from the provider link in the raw payload (lib/document-fetch).
    // Null state: no link, or not looked at yet.
    pdfState: varchar("pdf_state", { length: 20 }),
    pdfReason: varchar("pdf_reason", { length: 40 }),
    pdfAttempts: integer("pdf_attempts").notNull().default(0),
    pdfNextAttemptAt: timestamp("pdf_next_attempt_at"),
    // sha256 of the link and the host only: the link itself can act as a token
    pdfUrlHash: varchar("pdf_url_hash", { length: 64 }),
    pdfHost: varchar("pdf_host", { length: 255 }),
    linkMethod: varchar("link_method", { length: 30 }),
    ignoreReason: text("ignore_reason"),
    // Last code of a failed build from this row; cleared when the row is linked or ignored.
    buildFailure: varchar("build_failure", {
      length: 40,
    }).$type<InboundBuildFailure>(),
    status: integer("status")
      .notNull()
      .default(INBOUND_DOCUMENT_STATUS.UNMATCHED),
    matchedExpenseId: uuid("matched_expense_id").references(() => expenses.id, {
      onDelete: "set null",
    }),
    matchedInvoiceId: uuid("matched_invoice_id").references(() => invoices.id, {
      onDelete: "set null",
    }),
    matchedCreditNoteId: uuid("matched_credit_note_id").references(
      () => creditNotes.id,
      { onDelete: "set null" },
    ),
    // Bridge to the document model. This stays; #817 F3 drops the matched_* columns beside it.
    documentId: uuid("document_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "inbound_document_document_fk",
      columns: [table.orgId, table.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("set null"),
    index("inbound_document_document_idx").on(table.orgId, table.documentId),
    index("inbound_document_org_status_idx").on(table.orgId, table.status),
    index("inbound_document_matched_expense_idx").on(table.matchedExpenseId),
    index("inbound_document_external_ref_idx").on(table.externalRef),
    uniqueIndex("inbound_document_org_source_ref_idx").on(
      table.orgId,
      table.source,
      table.externalRef,
    ),
    index("inbound_document_org_sha256_idx").on(
      table.orgId,
      table.contentSha256,
    ),
    index("inbound_document_pdf_state_idx").on(
      table.pdfState,
      table.pdfNextAttemptAt,
    ),
    check(
      "inbound_document_direction_check",
      sql`${table.direction} IN ('purchase', 'sale')`,
    ),
    orgIsolation(table.orgId),
  ],
);

export type CountryIntegrationCredential =
  typeof countryIntegrationCredentials.$inferSelect;
export type NewCountryIntegrationCredential =
  typeof countryIntegrationCredentials.$inferInsert;
export type CountryIntegrationSubmission =
  typeof countryIntegrationSubmissions.$inferSelect;
export type NewCountryIntegrationSubmission =
  typeof countryIntegrationSubmissions.$inferInsert;
export type InboundDocument = typeof inboundDocuments.$inferSelect;
export type NewInboundDocument = typeof inboundDocuments.$inferInsert;
