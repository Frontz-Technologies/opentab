/**
 * Reports public surface for other lib modules. Pages and actions inside
 * `app/` still import the query files directly.
 *
 * `basis.ts` says what the revenue and unpaid-invoice queries count. Read it
 * (never copy the numbers) when you describe a figure to a user or a model.
 */
export {
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  getOutstanding,
  getOutstandingAgeing,
  listOutstandingInvoices,
  getExpenseTotal,
  getExpensesByCategory,
} from "./queries";
export {
  REVENUE_BASIS,
  OUTSTANDING_BASIS,
  expenseBasis,
  describeBasis,
  REVENUE_INVOICE_STATUSES,
  REVENUE_CREDIT_NOTE_STATUSES,
  OUTSTANDING_INVOICE_STATUSES,
} from "./basis";
export { openBalance, creditedAmount, FULL_CREDIT_TOLERANCE } from "./sql";
export { resolveReclaimsVat } from "./vat-status";
export { percentChange } from "./percent-change";
export {
  clientShare,
  isPositiveTotal,
  positiveTotalOf,
  withClientShares,
} from "./client-share";
export { getVatPosition } from "./vat";
export { vatPeriodRange } from "./vat-period";
export type { VatPeriod, VatPeriodRange } from "./vat-period";
export {
  parseTaxSettings,
  mergedTaxSettings,
  taxSettingsSchema,
} from "./tax/settings";
export type { ReportBasis } from "./basis";
export type { TaxProjectionResult } from "./tax/types";
export type {
  AgeingBucketName,
  AgeingBucketRow,
  OutstandingInvoiceRow,
  ExpenseByCategoryRow,
  RevenueByCientRow,
  TimeBucketRow,
} from "./types";
export type { VatCardData } from "./insights/types";
