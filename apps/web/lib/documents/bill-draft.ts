import { and, eq, inArray } from "drizzle-orm";
import { documents, type InboundDocument } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  createDocumentOnce,
  PURCHASE_KINDS,
  type AutoProof,
  type NewDocument,
} from "@/lib/books";
import { matchSupplier } from "@/lib/expenses";
import { getFxRateWithFallback } from "@/lib/fx";
import type { SupportedCurrencyCode } from "@/lib/currency";
import { assertOutsideTenantScope } from "@/lib/tenancy";
import { db } from "@/lib/db";
import { billFromRecord, type BillRecord } from "./bill-from-record";
import { baseCurrency } from "./draft-expense";

/** What is written for a record that becomes a bill or a supplier credit. */
export interface BillPlan {
  document: NewDocument;
  /** Pays a new bill by itself; never a credit. */
  paid?: AutoProof | null;
}

/**
 * Reads what a record's bill needs beyond the record: the supplier's contact by
 * tax ID and the day's rate. A network call, so never inside a scope.
 */
export async function prepareBillFromRecord(
  db: Db,
  orgId: string,
  record: BillRecord & { issueDate: string; currency: string | null },
  base: string,
): Promise<BillPlan> {
  assertOutsideTenantScope("The exchange rate");
  const currency = record.currency?.toUpperCase() ?? base;
  const rate =
    currency === base
      ? null
      : (
          await getFxRateWithFallback(
            new Date(`${record.issueDate}T00:00:00Z`),
            currency as SupportedCurrencyCode,
            base as SupportedCurrencyCode,
          )
        ).rate.toFixed(6);
  const supplier = record.counterpartyTaxId
    ? await matchSupplier(
        db,
        orgId,
        record.counterpartyTaxId,
        null,
        record.counterpartyCountry,
      )
    : null;
  return {
    document: billFromRecord(orgId, record, {
      issueDate: record.issueDate,
      currencyCode: currency,
      exchangeRate: rate,
      contactId: supplier?.contactId ?? null,
    }),
  };
}

/** The bill plan of a stored row, for a caller that books records as bills. */
export async function prepareBillOfRow(
  row: InboundDocument,
): Promise<{ bill: BillPlan }> {
  const record = {
    ...row,
    issueDate: row.issueDate ?? new Date().toISOString().slice(0, 10),
  };
  const base = await baseCurrency(db, row.orgId);
  return {
    bill: await prepareBillFromRecord(db, row.orgId, record, base),
  };
}

/**
 * The bill or supplier credit an earlier write made under this key; `gone`
 * when a person voided or deleted it, so the record is not booked again.
 */
export async function billHeldBy(
  db: Db,
  orgId: string,
  key: string,
): Promise<{ id: string; gone: boolean } | null> {
  const [held] = await db
    .select({
      id: documents.id,
      status: documents.status,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.importIdempotencyKey, key),
        inArray(documents.kind, [...PURCHASE_KINDS]),
      ),
    );
  return held
    ? { id: held.id, gone: held.status === "void" || !!held.deletedAt }
    : null;
}

/** Writes the planned bill under its key, once. */
export async function insertBill(
  db: Db,
  plan: BillPlan,
  key: string,
): Promise<{ id: string; created: boolean }> {
  const { document, paid } = plan;
  return document.kind === "bill"
    ? createBill(db, { document, paid, importIdempotencyKey: key })
    : createDocumentOnce(db, { ...document, importIdempotencyKey: key });
}
