import {
  check,
  foreignKey,
  index,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { documentLines } from "./document-lines";
import { documents } from "./documents";
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { taxRates } from "./tax-rates";

/** Tax on a document line, with the exemption reason when none is due. */
export const documentLineTaxes = pgTable(
  "document_line_tax",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").notNull(),
    lineId: uuid("line_id").notNull(),
    taxType: text("tax_type").notNull(),
    categoryCode: varchar("category_code", { length: 10 }),
    rate: numeric("rate", { precision: 7, scale: 4 }),
    baseAmount: numeric("base_amount", { precision: 15, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    exemptionReasonCode: varchar("exemption_reason_code", { length: 30 }),
    exemptionReasonText: text("exemption_reason_text"),
    taxRateId: uuid("tax_rate_id").references(() => taxRates.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    foreignKey({
      name: "document_line_tax_document_fk",
      columns: [t.orgId, t.documentId],
      foreignColumns: [documents.orgId, documents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "document_line_tax_line_fk",
      columns: [t.orgId, t.lineId],
      foreignColumns: [documentLines.orgId, documentLines.id],
    }).onDelete("cascade"),
    index("document_line_tax_org_idx").on(t.orgId),
    index("document_line_tax_document_idx").on(t.documentId),
    uniqueIndex("document_line_tax_one_vat_idx")
      .on(t.lineId)
      .where(sql`${t.taxType} = 'vat'`),
    check(
      "document_line_tax_type_valid",
      sql`${t.taxType} in ('vat','withholding','stamp_duty','fee','other')`,
    ),
    check("document_line_tax_amount_nonneg", sql`${t.amount} >= 0`),
    check(
      "document_line_tax_vat_category",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} is not null`,
    ),
    check(
      "document_line_tax_vat_s",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} <> 'S' or (coalesce(${t.rate} > 0, false) and ${t.exemptionReasonCode} is null and ${t.exemptionReasonText} is null)`,
    ),
    check(
      "document_line_tax_vat_z",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} <> 'Z' or (coalesce(${t.rate} = 0, false) and ${t.exemptionReasonCode} is null and ${t.exemptionReasonText} is null)`,
    ),
    check(
      "document_line_tax_vat_exempt",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} not in ('E','AE','K','G') or (coalesce(${t.rate} = 0, false) and (${t.exemptionReasonCode} is not null or ${t.exemptionReasonText} is not null))`,
    ),
    check(
      "document_line_tax_vat_o",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} <> 'O' or (${t.rate} is null and ${t.amount} = 0 and (${t.exemptionReasonCode} is not null or ${t.exemptionReasonText} is not null))`,
    ),
    check(
      "document_line_tax_vat_lm",
      sql`${t.taxType} <> 'vat' or ${t.categoryCode} not in ('L','M') or coalesce(${t.rate} >= 0, false)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export type DocumentLineTax = typeof documentLineTaxes.$inferSelect;
export type NewDocumentLineTax = typeof documentLineTaxes.$inferInsert;
