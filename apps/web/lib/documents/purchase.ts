import { and, eq, sql } from "drizzle-orm";
import { expenses, type InboundDocument } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

/**
 * A transmitted record the business made as buyer (a purchase, not a sale).
 * The country module decides by document type; it is loaded on demand
 * because lib/country imports this module back.
 */
type Row = Pick<InboundDocument, "source" | "rawPayloadJson">;

export interface PurchaseSupplier {
  name: string | null;
  taxId: string | null;
}

export async function purchaseChecks() {
  const country = await import("@/lib/country");
  return {
    isPurchase: (row: Row) => country.isPurchaseRecord(row),
    supplierOf: (row: Row): PurchaseSupplier | null =>
      country.purchaseSupplierOf(row),
  };
}

/** The supplier of a purchase record (its issuer), or null for any other row. */
export async function purchaseSupplier(
  row: Row,
): Promise<PurchaseSupplier | null> {
  return (await purchaseChecks()).supplierOf(row);
}

const DUPLICATE_WINDOW_DAYS = 7;

/** Lower case, accents and punctuation gone, spaces collapsed. */
export function normalizeSupplierName(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * An expense of the same supplier (same VAT number, or same name) dated
 * within a week of the document, whatever its total or currency. The same
 * bill may be typed in or mailed with no number and in another currency, so
 * this only ever raises a flag. A supplier credit note (negative) is never a
 * copy. Every query is scoped to `orgId`.
 */
export async function findSameSupplierWithinWeek(
  orgId: string,
  record: { issueDate: string | null },
  supplier: PurchaseSupplier,
  orgCountryCode: string | null | undefined,
): Promise<string | undefined> {
  const name = normalizeSupplierName(supplier.name ?? "");
  const taxId = supplier.taxId
    ? normalizeTaxId(supplier.taxId, orgCountryCode)
    : "";
  if (record.issueDate === null || (name === "" && taxId === "")) {
    return undefined;
  }
  const rows = await db
    .select({
      id: expenses.id,
      contactName: expenses.contactName,
      taxId: taxIdSql(expenses.contactVatNumber, orgCountryCode),
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        sql`${expenses.total}::numeric >= 0`,
        sql`${expenses.expenseDate} between ${record.issueDate}::date - ${DUPLICATE_WINDOW_DAYS}::int and ${record.issueDate}::date + ${DUPLICATE_WINDOW_DAYS}::int`,
      ),
    )
    .limit(500);
  return rows.find(
    (c) =>
      (taxId !== "" && c.taxId === taxId) ||
      (name !== "" && normalizeSupplierName(c.contactName ?? "") === name),
  )?.id;
}
