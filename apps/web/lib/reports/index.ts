/**
 * Reports public surface for lib modules; app/ imports query files directly.
 * Read basis.ts before describing a figure: it defines what queries count.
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
  getCashFlowData,
} from "./queries";
export { comparisonRange, periodToDateRange, timeBucket } from "./periods";
export { getCachedOrCompute } from "./cache";
export { generateInsights } from "./insights";
export { pnlToCsv } from "./export/csv";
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
export type { TaxProjectionResult } from "@opentab/country-kit";
export type {
  AgeingBucketName,
  AgeingBucketRow,
  OutstandingInvoiceRow,
  ExpenseByCategoryRow,
  RevenueByCientRow,
  TimeBucketRow,
} from "./types";
export type { VatCardData } from "./insights/types";
export type {
  DashboardData,
  PeriodKey,
  PnlReportData,
  VatReportData,
} from "./types";
export {
  monthsBetween,
  PERIOD_PRESETS,
  resolvePeriod,
  todayInZone,
  yearEarlier,
} from "./period";
export type { PeriodPreset, ResolvedPeriod } from "./period";
