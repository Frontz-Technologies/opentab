import { PURCHASE_KINDS, REVENUE_KINDS, type Kind } from "@/lib/books";
import { OWED_KINDS, statusesOf } from "./document-sql";

/** What the report queries count, built from the constants their SQL uses. The tool catalogue reads it. */

export type ReportBasis = {
  /** Column that decides which period a document falls in. */
  dateField: "issue_date" | "due_date";
  /** `gross_incl_vat` is the open balance for unpaid invoices. */
  amounts: "gross_incl_vat" | "net_excl_vat";
  /** Document kinds counted, and the statuses in which they count. */
  kinds: Kind[];
  statuses: string[];
  /** netted and negative_expenses subtract credits; reduce_balance takes them off the open balance, never below zero. */
  creditNotes: "netted" | "reduce_balance" | "negative_expenses";
  /** Credit note statuses that count, by name. */
  creditNoteStatuses: string[];
  /** How foreign-currency documents reach the base currency. */
  conversion: "exchange_rate_stored_on_each_document";
};

const counted = (kinds: readonly Kind[]) => ({
  kinds: [...kinds],
  statuses: statusesOf(kinds),
});

/** Basis of the revenue queries. Revenue never includes VAT: it is owed to the tax office. */
export const REVENUE_BASIS: ReportBasis = {
  ...counted(REVENUE_KINDS),
  dateField: "issue_date",
  amounts: "net_excl_vat",
  creditNotes: "netted",
  creditNoteStatuses: statusesOf(["credit_note"]),
  conversion: "exchange_rate_stored_on_each_document",
};

/** Basis of the unpaid-invoice queries: outstanding keeps VAT, the client still has to pay it. */
export const OUTSTANDING_BASIS: ReportBasis = {
  ...counted(OWED_KINDS),
  dateField: "due_date",
  amounts: "gross_incl_vat",
  creditNotes: "reduce_balance",
  creditNoteStatuses: statusesOf(["credit_note"]),
  conversion: "exchange_rate_stored_on_each_document",
};

/** VAT is excluded from expenses only when the business reclaims it. */
export function expenseBasis(reclaimsVat: boolean): ReportBasis {
  return {
    ...counted(PURCHASE_KINDS),
    dateField: "issue_date",
    amounts: reclaimsVat ? "net_excl_vat" : "gross_incl_vat",
    creditNotes: "negative_expenses",
    creditNoteStatuses: statusesOf(["supplier_credit"]),
    conversion: "exchange_rate_stored_on_each_document",
  };
}

/** One-line plain text of a basis, for tool descriptions. */
export function describeBasis(basis: ReportBasis): string {
  const amounts =
    basis.amounts === "gross_incl_vat" ? "including VAT" : "excluding VAT";
  const credits =
    basis.creditNotes === "netted"
      ? `credit notes (${basis.creditNoteStatuses.join(", ")}) are subtracted; a void invoice counts only when credit notes cover it in full`
      : basis.creditNotes === "negative_expenses"
        ? "supplier credit notes are expenses with negative amounts and are subtracted"
        : `credit notes (${basis.creditNoteStatuses.join(", ")}) reduce each invoice's open balance, never below zero; a fully credited invoice is not listed`;
  return `Amounts are ${amounts}; counted: ${basis.kinds.join(", ")} in status ${basis.statuses.join(", ")}; dated by ${basis.dateField}; ${credits}.`;
}
