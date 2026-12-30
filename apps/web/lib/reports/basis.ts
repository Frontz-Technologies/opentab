/**
 * What the report queries count. The tool catalogue reads these; the rules
 * themselves are in document-sql.ts: a void invoice counts only if credits
 * cover it in full, else it and its credit notes count as nothing.
 */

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
   * netted subtracts credit notes from the total; reduce_balance takes them off
   * each invoice's open balance, never below zero. negative_expenses: supplier
   * credit notes are expenses below zero.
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
  statuses: ["sent", "paid", "published"],
  creditNotes: "netted",
  creditNoteStatuses: ["published", "sent"],
  conversion: "exchange_rate_stored_on_each_document",
};

/**
 * Basis of `getOutstanding` and the unpaid-invoice queries (open balance).
 * Outstanding stays with VAT: it is the amount the client still has to pay.
 */
export const OUTSTANDING_BASIS: ReportBasis = {
  dateField: "due_date",
  amounts: "gross_incl_vat",
  statuses: ["sent", "published"],
  creditNotes: "reduce_balance",
  creditNoteStatuses: ["published", "sent"],
  conversion: "exchange_rate_stored_on_each_document",
};

/**
 * Expenses have no status, so every expense dated in the period counts. VAT is
 * excluded only when the business reclaims it. Supplier credit notes are
 * expenses with negative amounts.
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
