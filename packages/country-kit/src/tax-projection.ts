export type EntityType = "freelancer" | "oe" | "ee" | "ike" | "epe" | "ae";

export interface TaxProjectionInput {
  annualRevenue: number;
  deductibleExpenses: number;
  entityType: EntityType;
  birthDate?: string;
  efkaCategory: number;
  /** Calendar year the business started; unknown when absent. */
  businessStartYear?: number;
  /**
   * A company or partnership that came from a conversion or merger gets no
   * new-business advance reduction. Ignored for freelancers.
   */
  formedByConversionOrMerger?: boolean;
  /** Tax year the figures are for. Defaults to the latest rules year (2026). */
  taxYear?: number;
}

export interface BracketBreakdown {
  from: number;
  to: number;
  rate: number;
  taxAmount: number;
}

export interface TaxProjectionResult {
  taxableIncome: number;
  incomeTax: number;
  taxPrepayment: number;
  /** The new-business reduction was applied to `taxPrepayment`. */
  advanceReduced: boolean;
  efkaAnnual: number;
  dividendTax: number | null;
  totalObligations: number;
  effectiveRate: number;
  bracketBreakdown: BracketBreakdown[];
}

/** A tax estimate for a year with no table: a typed result, not a crash. */
export interface TaxTableMissing {
  error: "tax_table_missing";
  table: string;
  year: number;
}
