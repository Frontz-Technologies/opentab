import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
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
import { contacts } from "./contacts";
import { documentSeries } from "./document-series";
import { expenseCategories } from "./expense-categories";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";

// Kind rules the CHECKs spell out. The same lists live in apps/web/lib/books (kinds.ts,
// transitions.ts); apps/web/__tests__/db/document-kind-lists.test.ts fails when
// the lists in the CHECKs and in the code differ, in either direction.
type KindRule = {
  statuses: string[];
  sale: boolean;
  typeCode: string | null;
  due: boolean;
  validUntil: "required" | "optional" | "forbidden";
  reason: "required" | "optional" | "forbidden";
  numberAlways?: boolean;
};

const KIND_RULES: Record<string, KindRule> = {
  invoice: {
    statuses: ["draft", "issued", "void"],
    sale: true,
    typeCode: "380",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  credit_note: {
    statuses: ["draft", "issued", "void"],
    sale: true,
    typeCode: "381",
    due: false,
    validUntil: "forbidden",
    reason: "required",
  },
  debit_note: {
    statuses: ["draft", "issued", "void"],
    sale: true,
    typeCode: "383",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  proforma: {
    statuses: ["draft", "issued", "converted", "void"],
    sale: true,
    typeCode: "325",
    due: false,
    validUntil: "optional",
    reason: "forbidden",
  },
  quote: {
    statuses: ["draft", "sent", "accepted", "rejected", "converted"],
    sale: true,
    typeCode: null,
    due: false,
    validUntil: "required",
    reason: "forbidden",
    numberAlways: true,
  },
  bill: {
    statuses: ["booked", "void"],
    sale: false,
    typeCode: "380",
    due: true,
    validUntil: "forbidden",
    reason: "forbidden",
  },
  supplier_credit: {
    statuses: ["booked", "void"],
    sale: false,
    typeCode: "381",
    due: false,
    validUntil: "forbidden",
    reason: "optional",
  },
};

const list = (values: string[]) => values.map((v) => `'${v}'`).join(", ");

const kindShape = (kind: string, r: KindRule): string => {
  const parts = [
    r.typeCode === null ? "type_code IS NULL" : `type_code = '${r.typeCode}'`,
    r.due ? null : "due_date IS NULL",
    r.validUntil === "required" ? "valid_until IS NOT NULL" : null,
    r.validUntil === "forbidden" ? "valid_until IS NULL" : null,
    r.numberAlways
      ? "number IS NOT NULL"
      : r.sale
        ? "(number IS NOT NULL OR status = 'draft')"
        : null,
    r.reason === "required" ? "reason IS NOT NULL" : null,
    r.reason === "forbidden" ? "reason IS NULL AND reason_note IS NULL" : null,
    r.sale
      ? "category_id IS NULL AND (issuer = 'external' OR contact_id IS NOT NULL)"
      : "issuer = 'external'",
  ].filter((p): p is string => p !== null);
  return `kind <> '${kind}' OR (${parts.join(" AND ")})`;
};

const statusCase = `CASE kind ${Object.entries(KIND_RULES)
  .map(([k, r]) => `WHEN '${k}' THEN status IN (${list(r.statuses)})`)
  .join(" ")} ELSE false END`;

/** One booked record of any kind: invoice, credit note, quote, bill and the rest. */
export const documents = pgTable(
  "document",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    direction: text("direction").notNull(),
    typeCode: varchar("type_code", { length: 3 }),
    origin: text("origin").notNull(),
    integration: varchar("integration", { length: 50 }),
    issuer: text("issuer").notNull(),
    status: text("status").notNull(),
    seriesId: uuid("series_id"),
    number: varchar("number", { length: 100 }),
    /** `number` as matching compares it (`numberColumns` in books); "" for a number with nothing to compare. */
    numberKey: text("number_key"),
    contactId: uuid("contact_id"),
    counterpartyName: varchar("counterparty_name", { length: 255 }),
    counterpartyTaxId: varchar("counterparty_tax_id", { length: 50 }),
    counterpartyCountry: char("counterparty_country", { length: 2 }),
    counterpartyDetails: jsonb("counterparty_details"),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }),
    validUntil: date("valid_until", { mode: "string" }),
    categoryId: uuid("category_id"),
    currencyCode: char("currency_code", { length: 3 }).notNull(),
    exchangeRate: numeric("exchange_rate", {
      precision: 18,
      scale: 8,
    }).notNull(),
    pricesIncludeTax: boolean("prices_include_tax").notNull().default(false),
    // computed: the writer derives every amount from lines; recorded: the amounts are
    // stated by the source and never recomputed. Set by the writer, no default.
    amountsMode: text("amounts_mode").notNull(),
    lineNetTotal: numeric("line_net_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    taxExclusiveTotal: numeric("tax_exclusive_total", {
      precision: 15,
      scale: 2,
    })
      .notNull()
      .default("0.00"),
    vatTotal: numeric("vat_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    taxInclusiveTotal: numeric("tax_inclusive_total", {
      precision: 15,
      scale: 2,
    })
      .notNull()
      .default("0.00"),
    withholdingTotal: numeric("withholding_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    otherTaxTotal: numeric("other_tax_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    payableTotal: numeric("payable_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    paidTotal: numeric("paid_total", { precision: 15, scale: 2 })
      .notNull()
      .default("0.00"),
    notes: text("notes"),
    terms: text("terms"),
    internalNotes: text("internal_notes"),
    reason: text("reason"),
    reasonNote: text("reason_note"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    importIdempotencyKey: varchar("import_idempotency_key", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("document_org_id_id_idx").on(t.orgId, t.id),
    foreignKey({
      name: "document_series_fk",
      columns: [t.orgId, t.seriesId, t.kind],
      foreignColumns: [
        documentSeries.orgId,
        documentSeries.id,
        documentSeries.kind,
      ],
    }),
    foreignKey({
      name: "document_contact_fk",
      columns: [t.orgId, t.contactId],
      foreignColumns: [contacts.orgId, contacts.id],
    }),
    foreignKey({
      name: "document_category_fk",
      columns: [t.orgId, t.categoryId],
      foreignColumns: [expenseCategories.orgId, expenseCategories.id],
    }),
    index("document_org_kind_status_idx").on(t.orgId, t.kind, t.status),
    index("document_org_direction_date_idx").on(
      t.orgId,
      t.direction,
      t.issueDate,
    ),
    index("document_org_contact_idx").on(t.orgId, t.contactId),
    index("document_org_series_idx").on(t.orgId, t.seriesId),
    index("document_org_number_key_idx").on(t.orgId, t.numberKey),
    index("document_org_category_idx").on(t.orgId, t.categoryId),
    index("document_org_counterparty_tax_id_idx").on(
      t.orgId,
      t.counterpartyTaxId,
    ),
    uniqueIndex("document_org_kind_number_idx")
      .on(t.orgId, t.kind, t.number)
      .where(
        sql`${t.direction} = 'sale' AND ${t.number} IS NOT NULL AND NOT (${t.issuer} = 'external' AND ${t.status} = 'void')`,
      ),
    uniqueIndex("document_import_idempotency_idx")
      .on(t.orgId, t.importIdempotencyKey)
      .where(sql`${t.importIdempotencyKey} IS NOT NULL`),
    check(
      "document_number_has_key",
      sql`(${t.number} IS NULL) = (${t.numberKey} IS NULL)`,
    ),
    check(
      "document_kind_valid",
      sql.raw(`kind IN (${list(Object.keys(KIND_RULES))})`),
    ),
    check(
      "document_direction_matches_kind",
      sql.raw(
        `direction = CASE WHEN kind IN (${list(
          Object.entries(KIND_RULES)
            .filter(([, r]) => !r.sale)
            .map(([k]) => k),
        )}) THEN 'purchase' ELSE 'sale' END`,
      ),
    ),
    check("document_status_valid", sql.raw(statusCase)),
    check(
      "document_origin_valid",
      sql`${t.origin} IN ('manual', 'import', 'integration', 'mailbox')`,
    ),
    check(
      "document_origin_integration",
      sql`(${t.origin} = 'integration') = (${t.integration} IS NOT NULL)`,
    ),
    check(
      "document_amounts_mode_valid",
      sql`${t.amountsMode} IN ('computed', 'recorded')`,
    ),
    check("document_issuer_valid", sql`${t.issuer} IN ('opentab', 'external')`),
    check(
      "document_issuer_origin",
      sql`${t.issuer} = 'external' OR ${t.origin} IN ('manual', 'import')`,
    ),
    check(
      "document_series_issuer",
      sql`${t.issuer} = 'opentab' OR ${t.seriesId} IS NULL`,
    ),
    check("document_exchange_rate_positive", sql`${t.exchangeRate} > 0`),
    check(
      "document_finite",
      sql`${t.exchangeRate} <> 'NaN' AND ${t.lineNetTotal} <> 'NaN' AND ${t.taxExclusiveTotal} <> 'NaN' AND ${t.vatTotal} <> 'NaN' AND ${t.taxInclusiveTotal} <> 'NaN' AND ${t.withholdingTotal} <> 'NaN' AND ${t.otherTaxTotal} <> 'NaN' AND ${t.payableTotal} <> 'NaN' AND ${t.paidTotal} <> 'NaN'`,
    ),
    check(
      "document_number_not_blank",
      sql`${t.number} IS NULL OR btrim(${t.number}) <> ''`,
    ),
    check(
      "document_currency_format",
      sql`${t.currencyCode}::text ~ '^[A-Z]{3}$'`,
    ),
    check(
      "document_totals_nonneg",
      sql`${t.lineNetTotal} >= 0 AND ${t.taxExclusiveTotal} >= 0 AND ${t.vatTotal} >= 0 AND ${t.taxInclusiveTotal} >= 0 AND ${t.withholdingTotal} >= 0 AND ${t.otherTaxTotal} >= 0 AND ${t.payableTotal} >= 0 AND ${t.paidTotal} >= 0`,
    ),
    check(
      "document_tax_inclusive_sum",
      sql`${t.taxInclusiveTotal} = ${t.taxExclusiveTotal} + ${t.vatTotal}`,
    ),
    check(
      "document_payable_sum",
      sql`${t.payableTotal} = ${t.taxInclusiveTotal} + ${t.otherTaxTotal} - ${t.withholdingTotal}`,
    ),
    check(
      "document_paid_within_payable",
      sql`${t.paidTotal} <= ${t.payableTotal}`,
    ),
    check(
      "document_reason_valid",
      sql`${t.reason} IS NULL OR ${t.reason} IN ('return', 'correction', 'discount', 'other')`,
    ),
    check(
      "document_deleted_draft_only",
      sql`${t.deletedAt} IS NULL OR ${t.status} = 'draft'`,
    ),
    ...Object.entries(KIND_RULES).map(([kind, rule]) =>
      check(`document_${kind}_shape`, sql.raw(kindShape(kind, rule))),
    ),
    orgIsolation(t.orgId),
  ],
);

export type Document = typeof documents.$inferSelect;
export type NewDocument = typeof documents.$inferInsert;
