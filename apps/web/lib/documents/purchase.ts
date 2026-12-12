import { and, eq, sql } from "drizzle-orm";
import {
  expenses,
  INBOUND_DOCUMENT_SOURCE,
  type InboundDocument,
} from "@opentab/db/schema";
import { db } from "@/lib/db";
import { normalizeTaxId } from "./normalize-number";
import { taxIdSql } from "./tax-id-sql";

type Row = Pick<InboundDocument, "source" | "rawPayloadJson">;

export interface PurchaseSupplier {
  name: string | null;
  taxId: string | null;
}

/**
 * The supplier of a purchase record (a transmitted record the business made
 * as buyer): its issuer. Null for any other row. The country module decides
 * by document type; it is loaded on demand because lib/country imports this
 * module back, so a static import would cycle.
 */
export async function purchaseSupplier(
  row: Row,
): Promise<PurchaseSupplier | null> {
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) return null;
  return (await import("@/lib/country")).purchaseSupplierOf(row);
}

/** A purchase whose VAT needs a person (VAT on a reverse-charge type): amounts are never set from it. */
export async function purchaseNeedsPerson(row: Row): Promise<boolean> {
  if (row.source !== INBOUND_DOCUMENT_SOURCE.MYDATA_TRANSMITTED) return false;
  return (await import("@/lib/country")).purchaseNeedsPerson(row);
}

/** The ids of the rows among `rows` that need a person (see `purchaseNeedsPerson`). */
export async function purchasesNeedingPerson(
  rows: (Row & { id: string })[],
): Promise<Set<string>> {
  const flags = await Promise.all(rows.map((r) => purchaseNeedsPerson(r)));
  return new Set(rows.filter((_, i) => flags[i]).map((r) => r.id));
}

/** The supplier of each purchase record among `rows`, by row id; other rows are left out. */
export async function purchaseSuppliers(
  rows: (Row & { id: string })[],
): Promise<Map<string, PurchaseSupplier>> {
  const found = await Promise.all(
    rows.map(async (r) => [r.id, await purchaseSupplier(r)] as const),
  );
  return new Map(
    found.filter((f): f is [string, PurchaseSupplier] => f[1] !== null),
  );
}

const DUPLICATE_WINDOW_DAYS = 7;

/** Lower case, accents, dots and apostrophes gone, other punctuation a space, spaces collapsed. */
export function normalizeSupplierName(raw: string): string {
  return (
    raw
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      // S.A. and SA are the same name; other punctuation separates words.
      .replace(/[.'\u2019]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  );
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
        // Names are folded in code (accents, punctuation), so every expense of
        // the 15-day window is read, with no row cap that could hide the match.
        sql`${expenses.expenseDate} between ${record.issueDate}::date - ${DUPLICATE_WINDOW_DAYS}::int and ${record.issueDate}::date + ${DUPLICATE_WINDOW_DAYS}::int`,
      ),
    )
    .orderBy(sql`abs(${expenses.expenseDate} - ${record.issueDate}::date)`);
  return rows.find(
    (c) =>
      (taxId !== "" && c.taxId === taxId) ||
      (name !== "" && normalizeSupplierName(c.contactName ?? "") === name),
  )?.id;
}
