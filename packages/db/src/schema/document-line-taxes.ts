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
import { organisations } from "./organisations";
import { orgIsolation } from "./tenancy";
import { quoted, SALE_CATEGORIES } from "../rules";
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
  (t) => {
    const notVat = sql`${t.taxType} <> 'vat'`;
    const none = sql`(${t.exemptionReasonCode} is null and ${t.exemptionReasonText} is null)`;
    return [
      // One key for both: the line must belong to this document (cascades through the line).
      foreignKey({
        name: "document_line_tax_line_fk",
        columns: [t.orgId, t.documentId, t.lineId],
        foreignColumns: [
          documentLines.orgId,
          documentLines.documentId,
          documentLines.id,
        ],
      }).onDelete("cascade"),
      index("document_line_tax_line_idx").on(t.orgId, t.documentId, t.lineId),
      uniqueIndex("document_line_tax_one_vat_idx")
        .on(t.lineId)
        .where(sql`${t.taxType} = 'vat'`),
      index("document_line_tax_rate_idx").on(t.taxRateId),
      check(
        "document_line_tax_type_valid",
        sql`${t.taxType} in ('vat','withholding','stamp_duty','fee','other')`,
      ),
      check("document_line_tax_amount_nonneg", sql`${t.amount} >= 0`),
      check(
        "document_line_tax_finite",
        sql`${t.rate} <> 'NaN' AND ${t.baseAmount} <> 'NaN' AND ${t.amount} <> 'NaN'`,
      ),
      // EN 16931 rules per category, as published for Peppol BIS Billing 3.0:
      // https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/
      check(
        "document_line_tax_vat_category",
        sql`${t.taxType} <> 'vat' or coalesce(${t.categoryCode} in (${sql.raw(quoted(SALE_CATEGORIES))}), false)`,
      ),
      // BR-S-05, BR-S-10
      check(
        "document_line_tax_vat_s",
        sql`${notVat} or ${t.categoryCode} <> 'S' or (coalesce(${t.rate} > 0, false) and ${none})`,
      ),
      // BR-Z-05, BR-Z-09, BR-Z-10
      check(
        "document_line_tax_vat_z",
        sql`${notVat} or ${t.categoryCode} <> 'Z' or (coalesce(${t.rate} = 0, false) and ${t.amount} = 0 and ${none})`,
      ),
      // BR-E-05/09; the reason (BR-E-10) is asked by lib/books when OpenTab issues the sale
      check(
        "document_line_tax_vat_e",
        sql`${notVat} or ${t.categoryCode} <> 'E' or (coalesce(${t.rate} = 0, false) and ${t.amount} = 0)`,
      ),
      // BR-AE-05/09, BR-IC-05/09 (K), BR-G-05/09; the reasons (BR-AE-10, BR-IC-10, BR-G-10) are asked by lib/books when OpenTab issues the sale
      check(
        "document_line_tax_vat_exempt",
        sql`${notVat} or ${t.categoryCode} not in ('AE','K','G') or (coalesce(${t.rate} = 0, false) and ${t.amount} = 0)`,
      ),
      // BR-O-05/09; the reason (BR-O-10) is asked by lib/books when OpenTab issues the sale
      check(
        "document_line_tax_vat_o",
        sql`${notVat} or ${t.categoryCode} <> 'O' or (${t.rate} is null and ${t.amount} = 0)`,
      ),
      // BR-AF-05/10 (L), BR-AG-05/10 (M)
      check(
        "document_line_tax_vat_lm",
        sql`${notVat} or ${t.categoryCode} not in ('L','M') or (coalesce(${t.rate} >= 0, false) and ${none})`,
      ),
      orgIsolation(t.orgId),
    ];
  },
);

export type DocumentLineTax = typeof documentLineTaxes.$inferSelect;
export type NewDocumentLineTax = typeof documentLineTaxes.$inferInsert;
