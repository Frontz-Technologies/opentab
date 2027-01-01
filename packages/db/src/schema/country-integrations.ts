import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  integer,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { SEND_UNCLEAR_CODE } from "@opentab/country-kit";
import { organisations } from "./organisations";
import { documents } from "./documents";
import { oneOf } from "./one-of";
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

const { FAILED, FAILED_PERMANENT } = COUNTRY_INTEGRATION_SUBMISSION_STATUS;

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
    lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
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
    /** A failed send with no clear answer: nobody knows whether the document arrived. */
    unclear: boolean("unclear")
      .notNull()
      .generatedAlwaysAs(
        sql.raw(
          `status in (${FAILED}, ${FAILED_PERMANENT}) and attempt_count > 0 and coalesce(error_code = '${SEND_UNCLEAR_CODE}', response_json is null)`,
        ),
      ),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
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
    index("country_integration_submission_kind_status_idx").on(
      table.kind,
      table.status,
    ),
    index("country_integration_submission_external_id_idx").on(
      table.orgId,
      table.externalId,
    ),
    check(
      "country_integration_submission_status_check",
      oneOf(table.status, COUNTRY_INTEGRATION_SUBMISSION_STATUS),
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
