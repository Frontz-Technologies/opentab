import { createHash } from "node:crypto";
import type { Db } from "@opentab/db";
import { Money, type ContentInput } from "@/lib/books";
import type { BillPlan } from "./bill-draft";
import {
  isSupportedCurrency,
  type SupportedCurrencyCode,
} from "@/lib/currency";
import { getFxRateWithFallback } from "@/lib/fx";
import { assertOutsideTenantScope } from "@/lib/tenancy";
import { orgCurrencyOf } from "./org-currency";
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
  // Booking goes on in euros where the organisation names no currency.
  return (await orgCurrencyOf(db, orgId)) ?? "EUR";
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

/** The bill prepared for an inbound record; nothing is written yet. */
export type DraftPlan = {
  /** The VAT was derived from the document itself: link without the VAT agreement check. */
  trusted?: boolean;
  bill: BillPlan;
  /** Runs in the insert transaction when the draft is new (not for a replayed key). */
  afterInsert?(
    tx: Tx,
    draft: { id: string; total: string; taxAmount: string },
  ): Promise<void>;
};

/** What stated lines add up to on the paper, and the VAT among it, both unsigned. */
export function statedTotals({
  lines,
}: Extract<ContentInput, { mode: "recorded" }>) {
  let net = new Money(0);
  let tax = new Money(0);
  let charges = new Money(0);
  for (const line of lines) {
    net = net.plus(line.netAmount);
    // A bill is compared by what its paper states: withheld tax is part of it.
    for (const t of line.taxes) {
      if (t.taxType === "vat") tax = tax.plus(t.amount);
      else if (t.taxType !== "withholding") charges = charges.plus(t.amount);
    }
  }
  return {
    total: net.plus(tax).plus(charges).toFixed(2),
    taxAmount: tax.toFixed(2),
  };
}

/** The total and VAT a plan is about to write, signed; a bill states them itself. */
export function plannedTotals(plan: DraftPlan) {
  const { content, kind } = plan.bill.document;
  if (!content || content.mode !== "recorded") {
    throw new Error("A planned bill states its amounts");
  }
  const stated = statedTotals(content);
  const sign = kind === "supplier_credit" ? -1 : 1;
  const signed = (amount: string) => new Money(amount).times(sign).toFixed(2);
  return {
    total: signed(stated.total),
    taxAmount: signed(stated.taxAmount),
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
