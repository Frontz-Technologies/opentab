import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { organisations } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import {
  prepareDraftExpense,
  type DraftExpenseOptions,
  type PreparedDraftExpense,
} from "@/lib/expenses";
import { Money } from "@/lib/books";
import type { BillPlan } from "./bill-draft";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import { assertOutsideTenantScope } from "@/lib/tenancy";
import { expenseSourceFor } from "./expense-source";
import type { Tx } from "./link";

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

export async function baseCurrency(db: Db, orgId: string): Promise<string> {
  const [org] = await db
    .select({ defaultCurrency: organisations.defaultCurrency })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  return org?.defaultCurrency ?? "EUR";
}

/**
 * Needs the real rate to base currency; without one the record stays unmatched
 * for review, not rate 1 or a failed sync. A missing currency means the
 * organisation default. Reads the base currency through `db`, then asks for
 * the rate: pass a `db` that is not an open scope, or read `baseCurrency` in
 * the scope and call `hasRealRate` after it closed.
 */
export async function canDraftWithRealRate(
  db: Db,
  orgId: string,
  record: Pick<DraftableRecord, "currency" | "issueDate">,
): Promise<boolean> {
  return hasRealRate(await baseCurrency(db, orgId), record);
}

/** The rate half of `canDraftWithRealRate`: a network call, so never inside a scope. */
export async function hasRealRate(
  base: string,
  record: Pick<DraftableRecord, "currency" | "issueDate">,
): Promise<boolean> {
  assertOutsideTenantScope("The exchange rate");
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

/**
 * Source plus sha256 of the tax office UID, else the reference. Records of one
 * document share it; the unique index stops a second expense. `own` hashes the
 * record id: "Not a duplicate" cannot replay a UID sibling. At most 55 of the
 * 64 characters of `import_idempotency_key`.
 */
export function draftKeyFor(
  row: {
    id: string;
    source: string;
    sourceUid: string | null;
    externalRef: string | null;
  },
  opts: { own?: boolean } = {},
): string {
  const input = opts.own ? row.id : row.sourceUid || row.externalRef;
  if (!input) throw new Error("A source record needs a UID or a reference");
  const hash = createHash("sha256").update(input).digest("hex").slice(0, 32);
  return `src:${row.source}:${hash}`;
}

/**
 * What is prepared for an inbound record; nothing is written yet. A provider's
 * sync still plans an expense (`prepared`), everything else a bill (`bill`).
 */
export type DraftPlan = {
  /** The VAT was derived from the document itself: link without the VAT agreement check. */
  trusted?: boolean;
  /** Runs in the insert transaction when the draft is new (not for a replayed key). */
  afterInsert?(
    tx: Tx,
    draft: { id: string; total: string; taxAmount: string },
  ): Promise<void>;
} & ({ prepared: PreparedDraftExpense; bill?: never } | { bill: BillPlan });

/** The total and VAT a plan is about to write, signed; a bill states them itself. */
export function plannedTotals(plan: DraftPlan) {
  if ("prepared" in plan && plan.prepared) return plan.prepared.totals;
  const { content, kind } = (plan as { bill: BillPlan }).bill.document;
  if (!content || content.mode !== "recorded") {
    throw new Error("A planned bill states its amounts");
  }
  const sign = kind === "supplier_credit" ? -1 : 1;
  let net = new Money(0);
  let tax = new Money(0);
  let charges = new Money(0);
  for (const line of content.lines) {
    net = net.plus(line.netAmount);
    // A bill is compared by what its paper states: withheld tax is part of it.
    for (const t of line.taxes) {
      if (t.taxType === "vat") tax = tax.plus(t.amount);
      else if (t.taxType !== "withholding") charges = charges.plus(t.amount);
    }
  }
  return {
    total: net.plus(tax).plus(charges).times(sign).toFixed(2),
    taxAmount: tax.times(sign).toFixed(2),
  };
}

const cents = (value: string) => Number(value).toFixed(2);

/** Whether two money amounts (numeric text) are equal to the cent; null equals only null. */
export const sameMoney = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && cents(a) === cents(b));

/**
 * True when the keyed draft has the total and currency this row would make
 * now. An older
 * try may hold 0.00 or a typed total; never adopt it.
 */
export function isDraftFor(
  draft: { total: string; currencyCode: string },
  row: { amount: string | null; currency: string | null },
): boolean {
  return (
    row.amount !== null &&
    cents(draft.total) === cents(row.amount) &&
    (!row.currency || draft.currencyCode === row.currency.toUpperCase())
  );
}

/**
 * Reads and computes a record's draft expense before any write, for ingest and
 * the user's "create expense". Reads and prices (a network call), so never in
 * a scope: pass a `db` that is not one. Insert with `insertDraftExpense` in the transaction that links the record.
 */
export async function prepareExpenseFromRecord(
  db: Db,
  orgId: string,
  record: DraftableRecord,
): Promise<PreparedDraftExpense> {
  return prepareDraftExpense(db, orgId, {
    expenseDate: record.issueDate,
    currencyCode:
      record.currency?.toUpperCase() ?? (await baseCurrency(db, orgId)),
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
