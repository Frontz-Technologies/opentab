export type EntityType = "freelancer" | "oe" | "ee" | "ike" | "epe" | "ae";

export interface TaxProjectionInput {
  annualRevenue: number;
  deductibleExpenses: number;
  entityType: EntityType;
  birthDate?: string;
  efkaCategory: number;
  /**
   * Freelancer: first year of business. Company: new entity in its first
   * three financial years (art. 71 par. 3 ν. 4172/2013), not a conversion or merger.
   */
  isFirstYear: boolean;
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
