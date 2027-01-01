import { and, eq, inArray, type SQL } from "drizzle-orm";
import {
  documentFlags,
  documents,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  createBill,
  createDocumentOnce,
  PURCHASE_KINDS,
  type AutoProof,
  type NewDocument,
} from "@/lib/books";
import { companyToday } from "./company-day";
import { matchSupplier } from "@/lib/expenses";
import { columnRate, getFxRateWithFallback } from "@/lib/fx";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { assertOutsideTenantScope, inOrg } from "@/lib/tenancy";
import { billFromRecord, type BillRecord } from "./bill-from-record";
import { cancelledBefore, noteCancelledBefore } from "./cancelled-before";

/** What is written for a record that becomes a bill or a supplier credit. */
export interface BillPlan {
  document: NewDocument;
  /** Pays a new bill by itself; never a credit. */
  paid?: AutoProof | null;
}

type PricedRecord = BillRecord & {
  issueDate: string;
  currency: string | null;
};

/** The day's rate, null for the base currency. A network call, so never inside a scope. */
async function rateOf(currency: string, base: string, issueDate: string) {
  assertOutsideTenantScope("The exchange rate");
  if (currency === base) return null;
  const { rate } = await getFxRateWithFallback(
    new Date(`${issueDate}T00:00:00Z`),
    currency as SupportedCurrencyCode,
    base as SupportedCurrencyCode,
  );
  return columnRate(rate);
}

/** `rateOf` for a record that may stay unmatched: null when there is no real rate. */
export async function billRate(
  base: string,
  currency: string | null,
  issueDate: string,
): Promise<{ rate: string | null } | null> {
  assertOutsideTenantScope("The exchange rate");
  const code = currency?.toUpperCase() ?? base;
  if (!isSupportedCurrency(code) || !isSupportedCurrency(base)) return null;
  try {
    return { rate: await rateOf(code, base, issueDate) };
  } catch {
    return null;
  }
}

/** The bill of a record at a rate already asked. */
export async function billAtRate(
  db: Db,
  orgId: string,
  record: PricedRecord,
  { base, rate }: { base: string; rate: string | null },
  /** False when the caller names the supplier itself. */
  lookUpSupplier: boolean,
): Promise<BillPlan> {
  const supplier =
    lookUpSupplier && record.counterpartyTaxId
      ? await matchSupplier(
          db,
          orgId,
          record.counterpartyTaxId,
          null,
          record.counterpartyCountry,
        )
      : null;
  const document = billFromRecord(orgId, record, {
    issueDate: record.issueDate,
    currencyCode: record.currency?.toUpperCase() ?? base,
    exchangeRate: rate,
    contactId: supplier?.contactId ?? null,
  });
  // A looked-up rate holds only for the currency it was taken against.
  return { document: { ...document, ...(rate && { rateBase: base }) } };
}

/** `billAtRate` with the rate asked for, for a caller outside a scope. */
export async function prepareBillFromRecord(
  orgId: string,
  record: PricedRecord,
  base: string,
  lookUpSupplier = true,
): Promise<BillPlan> {
  const rate = await rateOf(
    record.currency?.toUpperCase() ?? base,
    base,
    record.issueDate,
  );
  return inOrg({ orgId }, (db) =>
    billAtRate(db, orgId, record, { base, rate }, lookUpSupplier),
  );
}

const stateOf = async (db: Db, orgId: string, where: SQL) => {
  const [doc] = await db
    .select({
      id: documents.id,
      status: documents.status,
      voidReason: documents.voidReason,
      deletedAt: documents.deletedAt,
    })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        inArray(documents.kind, [...PURCHASE_KINDS]),
        where,
      ),
    );
  return doc;
};

/** The bill that stayed when this one was merged away as a duplicate. */
async function survivorOf(db: Db, orgId: string, documentId: string) {
  const [merge] = await db
    .select({ keptId: documentFlags.relatedDocumentId })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.documentId, documentId),
        eq(documentFlags.kind, DOCUMENT_FLAG_KIND.SUGGESTED_MATCH),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.RESOLVED),
      ),
    );
  return merge?.keptId
    ? stateOf(db, orgId, eq(documents.id, merge.keptId))
    : undefined;
}

/**
 * The bill or supplier credit an earlier write made under this key; `gone`
 * when a person voided or deleted it, so the record is not booked again. A bill
 * merged away as a duplicate is not gone: the key names the one that stayed
 * (`merged`).
 */
export async function billHeldBy(
  db: Db,
  orgId: string,
  key: string,
): Promise<{ id: string; gone: boolean; merged?: true } | null> {
  const held = await stateOf(
    db,
    orgId,
    eq(documents.importIdempotencyKey, key),
  );
  if (!held) return null;
  const duplicate = held.status === "void" && held.voidReason === "duplicate";
  const kept = duplicate ? await survivorOf(db, orgId, held.id) : undefined;
  const bill = kept ?? held;
  return {
    id: bill.id,
    gone: bill.status === "void" || !!bill.deletedAt,
    ...(kept && { merged: true as const }),
  };
}

/** Writes the planned bill under its key, once. */
export async function insertBill(
  db: Db,
  plan: BillPlan,
  key: string,
): Promise<{ id: string; created: boolean }> {
  const { document, paid } = plan;
  // A repeat of a merged bill is the bill that stayed: nothing new is written.
  const held = await billHeldBy(db, document.orgId, key);
  if (held?.merged && !held.gone) return { id: held.id, created: false };
  if (document.kind !== "bill") {
    return createDocumentOnce(db, { ...document, importIdempotencyKey: key });
  }
  // What a person cancelled stays theirs: the copy is booked, never paid.
  const cancelled = !held && (await cancelledBefore(db, document));
  const made = await createBill(db, {
    document,
    paid:
      paid && !cancelled
        ? { ...paid, today: await companyToday(db, document.orgId) }
        : null,
    importIdempotencyKey: key,
  });
  if (cancelled && made.created) {
    await noteCancelledBefore(db, document.orgId, made.id);
  }
  return made;
}
