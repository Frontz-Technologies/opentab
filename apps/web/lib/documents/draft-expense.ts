import { and, eq } from "drizzle-orm";
import { expenses, organisations } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { createDraftExpense } from "@/lib/expenses";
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

/** The draft already made for this row (a retry after a failed link), if any. */
export async function findDraftForRow(
  orgId: string,
  rowId: string,
): Promise<string | null> {
  const [found] = await db
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(
        eq(expenses.orgId, orgId),
        eq(expenses.importIdempotencyKey, draftKeyFor(rowId)),
      ),
    );
  return found?.id ?? null;
}

/**
 * Creates the draft expense for one source record and returns its id. The one
 * place that turns a record into an expense, for ingest and for the user's
 * own "create expense" action. It does not link the record. With an
 * `idempotencyKey`, a second call with the same key returns the first
 * expense instead of drafting another.
 */
export async function createExpenseFromRecord(
  orgId: string,
  record: DraftableRecord,
  idempotencyKey?: string,
): Promise<string> {
  const { expense } = await createDraftExpense(
    orgId,
    {
      expenseDate: record.issueDate,
      currencyCode:
        record.currency?.toUpperCase() ?? (await baseCurrency(orgId)),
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
    },
    {
      source: expenseSourceFor(record.source),
      ...(idempotencyKey ? { importIdempotencyKey: idempotencyKey } : {}),
    },
  );
  return expense.id;
}
