import {
  INVOICE_STATUS,
  CREDIT_NOTE_STATUS,
  UNPAID_INVOICE_STATUSES,
} from "@opentab/db/schema";

/**
 * What the report queries count, in one place. The SQL in `queries.ts` reads
 * the status lists below, and the tool catalogue reads the same constants for
 * its `meta.basis` and descriptions, so a change to what "revenue" or "unpaid"
 * means is made here. One more rule lives in `sql.ts` (`invoiceCounts` and
 * `creditNoteCounts`): a cancelled invoice
 * credited in full still counts, and any other cancelled invoice and its
 * credit notes count as nothing.
 */

/** Invoice statuses counted as revenue (database values). */
export const REVENUE_INVOICE_STATUSES = [
  INVOICE_STATUS.SENT,
  INVOICE_STATUS.PARTIAL,
  INVOICE_STATUS.PAID,
  INVOICE_STATUS.PUBLISHED,
] as const;

/** Credit note statuses subtracted from revenue (database values). */
export const REVENUE_CREDIT_NOTE_STATUSES = [
  CREDIT_NOTE_STATUS.PUBLISHED,
  CREDIT_NOTE_STATUS.SENT,
] as const;

/** Invoice statuses counted as unpaid, together with an open balance above zero. */
export const OUTSTANDING_INVOICE_STATUSES = UNPAID_INVOICE_STATUSES;

const INVOICE_STATUS_NAMES = {
  [INVOICE_STATUS.DRAFT]: "draft",
  [INVOICE_STATUS.SENT]: "sent",
  [INVOICE_STATUS.PARTIAL]: "partially_paid",
  [INVOICE_STATUS.PAID]: "paid",
  [INVOICE_STATUS.CANCELLED]: "cancelled",
  [INVOICE_STATUS.PUBLISHED]: "published",
} as const;

const CREDIT_NOTE_STATUS_NAMES = {
  [CREDIT_NOTE_STATUS.DRAFT]: "draft",
  [CREDIT_NOTE_STATUS.PUBLISHED]: "published",
  [CREDIT_NOTE_STATUS.SENT]: "sent",
  [CREDIT_NOTE_STATUS.CANCELLED]: "cancelled",
} as const;

function invoiceStatusNames(ids: readonly number[]): string[] {
  return ids.map(
    (id) => INVOICE_STATUS_NAMES[id as keyof typeof INVOICE_STATUS_NAMES],
  );
}

function creditNoteStatusNames(ids: readonly number[]): string[] {
  return ids.map(
    (id) =>
      CREDIT_NOTE_STATUS_NAMES[id as keyof typeof CREDIT_NOTE_STATUS_NAMES],
  );
}

export type ReportBasis = {
  /** Column that decides which period a document falls in. */
  dateField: "issue_date" | "due_date" | "expense_date";
  /**
   * `net_excl_vat` sums `total - tax_amount`; `gross_incl_vat` sums `total`
   * (the open balance for unpaid invoices).
   */
  amounts: "gross_incl_vat" | "net_excl_vat";
  /** Invoice statuses counted, by name. */
  statuses: string[];
  /**
   * How credit notes count: `netted` subtracts them from the total,
   * `reduce_balance` takes them off each invoice's open balance (never below
   * zero), `negative_expenses`: supplier credit notes are expenses below zero.
   */
  creditNotes: "netted" | "reduce_balance" | "negative_expenses";
  /** Credit note statuses that count, by name. */
  creditNoteStatuses: string[];
  /** How foreign-currency documents reach the base currency. */
  conversion: "exchange_rate_stored_on_each_document";
};

/**
 * Basis of `getRevenue`, `getRevenueByClient` and `getRevenueByPeriod`.
 * Revenue never includes VAT: VAT collected is owed to the tax office.
 */
export const REVENUE_BASIS: ReportBasis = {
  dateField: "issue_date",
  amounts: "net_excl_vat",
  statuses: invoiceStatusNames(REVENUE_INVOICE_STATUSES),
  creditNotes: "netted",
  creditNoteStatuses: creditNoteStatusNames(REVENUE_CREDIT_NOTE_STATUSES),
  conversion: "exchange_rate_stored_on_each_document",
};

/**
 * Basis of `getOutstanding` and the unpaid-invoice queries (open balance).
 * Outstanding stays with VAT: it is the amount the client still has to pay.
 */
export const OUTSTANDING_BASIS: ReportBasis = {
  dateField: "due_date",
  amounts: "gross_incl_vat",
  statuses: invoiceStatusNames(OUTSTANDING_INVOICE_STATUSES),
  creditNotes: "reduce_balance",
  creditNoteStatuses: creditNoteStatusNames(REVENUE_CREDIT_NOTE_STATUSES),
  conversion: "exchange_rate_stored_on_each_document",
};

/**
 * Basis of `getExpenseTotal` and `getExpensesByCategory`. Expenses have no
 * status, so every expense dated in the period counts at once, drafts created
 * from a receipt included. VAT is left out only when the business reclaims it
 * (`resolveReclaimsVat`). Supplier credit notes synced from the tax office are expenses with negative amounts, so they are subtracted.
 */
export function expenseBasis(reclaimsVat: boolean): ReportBasis {
  return {
    dateField: "expense_date",
    amounts: reclaimsVat ? "net_excl_vat" : "gross_incl_vat",
    statuses: [],
    creditNotes: "negative_expenses",
    creditNoteStatuses: [],
    conversion: "exchange_rate_stored_on_each_document",
  };
}

/** One-line plain text of a basis, for tool descriptions. */
export function describeBasis(basis: ReportBasis): string {
  const amounts =
    basis.amounts === "gross_incl_vat" ? "including VAT" : "excluding VAT";
  const credits =
    basis.creditNotes === "netted"
      ? `credit notes (${basis.creditNoteStatuses.join(", ")}) are subtracted; a cancelled invoice counts only when credit notes credit it in full`
      : basis.creditNotes === "negative_expenses"
        ? "supplier credit notes are expenses with negative amounts and are subtracted"
        : `credit notes (${basis.creditNoteStatuses.join(", ")}) reduce each invoice's open balance, never below zero; a fully credited invoice is not listed`;
  return `Amounts are ${amounts}; ${basis.statuses.length > 0 ? `counted invoice statuses: ${basis.statuses.join(", ")}; ` : ""}dated by ${basis.dateField}; ${credits}.`;
}
