import { and, eq } from "drizzle-orm";
import { expenses, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import {
  prepareDraftExpense,
  type DraftExpenseOptions,
  type PreparedDraftExpense,
} from "@/lib/expenses";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import { expenseSourceFor } from "./expense-source";

/** The fields of a source record, as a fresh record or a stored row has them. */
export type DraftableRecord = {
  source: string;
  kind: string;
  issueDate: string;
  amount: string;
  currency?: string | null;
  documentNumber?: string | null;
  counterpartyName?: string | null;
  counterpartyTaxId?: string | null;
};

async function baseCurrency(orgId: string): Promise<string> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.defaultCurrency ?? "EUR";
}

/**
 * A draft expense needs the real exchange rate to base currency. An
 * unsupported currency, or a supported one with no rate available, would be
 * drafted at rate 1 or fail the whole sync, so the record stays unmatched
 * for review instead. A missing currency means the organisation default.
 */
export async function canDraftWithRealRate(
  orgId: string,
  record: Pick<DraftableRecord, "currency" | "issueDate">,
): Promise<boolean> {
  const base = await baseCurrency(orgId);
  const currency = record.currency?.toUpperCase() ?? base;
  if (!isSupportedCurrency(currency) || !isSupportedCurrency(base)) {
    return false;
  }
  if (currency === base) return true;
  try {
    await getFxRateWithFallback(
      new Date(`${record.issueDate}T00:00:00Z`),
      currency as SupportedCurrencyCode,
      base as SupportedCurrencyCode,
    );
    return true;
  } catch {
    return false;
  }
}

/** The idempotency key of the draft made for one stored row. */
export const draftKeyFor = (rowId: string) => `doc:${rowId}`;

/** A draft an older try left behind under the row's key. */
export interface KeyedDraft {
  id: string;
  total: string;
  currencyCode: string;
  taxAmount: string;
}

/**
 * The draft already made under this row's key, if any. Earlier code made the
 * draft and the link in two steps, so a crash between them left one unlinked.
 * Reads on `exec`, so it can run inside the transaction of the link.
 */
export async function findDraftForRow(
  exec: Pick<typeof db, "select">,
  orgId: string,
  rowId: string,
): Promise<KeyedDraft | null> {
  const [found] = await exec
    .select({
      id: expenses.id,
      total: expenses.total,
      currencyCode: expenses.currencyCode,
      taxAmount: expenses.taxAmount,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        eq(expenses.importIdempotencyKey, draftKeyFor(rowId)),
      ),
    );
  return found ?? null;
}

const cents = (value: string) => Number(value).toFixed(2);

/**
 * Whether a keyed draft is the expense this row would make now: the same total
 * and currency. One made by an older try from a row that was not read yet has
 * 0.00, or a total typed since, and must not be adopted for a read amount.
 */
export function isDraftFor(
  draft: KeyedDraft,
  row: { amount: string | null; currency: string | null },
): boolean {
  return (
    row.amount !== null &&
    cents(draft.total) === cents(row.amount) &&
    (!row.currency || draft.currencyCode === row.currency.toUpperCase())
  );
}

/**
 * Reads and computes everything the draft expense of one source record needs,
 * before any write (see `prepareDraftExpense`). The one place that turns a
 * record into an expense, for ingest and for the user's own "create expense"
 * action. Insert it with `insertDraftExpense`, in the transaction that links
 * the record.
 */
export async function prepareExpenseFromRecord(
  orgId: string,
  record: DraftableRecord,
): Promise<PreparedDraftExpense> {
  return prepareDraftExpense(orgId, {
    expenseDate: record.issueDate,
    currencyCode: record.currency?.toUpperCase() ?? (await baseCurrency(orgId)),
    usesInclusiveTax: true,
    supplierInvoiceNumber: record.documentNumber ?? "",
    contactName: record.counterpartyName ?? "",
    contactVatNumber: record.counterpartyTaxId ?? "",
    categoryId: "",
    description: "",
    notes: "",
    items: [
      {
        sortOrder: 0,
        name: record.counterpartyName ?? record.documentNumber ?? record.kind,
        description: "",
        quantity: "1",
        unitPrice: record.amount,
        taxRate: "0.00",
      },
    ],
  });
}

/** The insert options of the draft made for a record of this source. */
export function draftOptionsFor(
  source: string,
  idempotencyKey?: string,
): DraftExpenseOptions {
  return {
    source: expenseSourceFor(source),
    ...(idempotencyKey ? { importIdempotencyKey: idempotencyKey } : {}),
  };
}
