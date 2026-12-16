export type PeriodKey = "month" | "30days" | "quarter" | "year" | "all";

export type DateRange = { start: Date; end: Date };

export interface KpiData {
  value: number;
  previousValue: number | null;
  changePercent: number | null;
  secondary: string;
  /** The query failed: `value` is not a real figure: never show or use it. */
  unavailable?: boolean;
}

export interface TimeBucketRow {
  bucket: string;
  total: number;
}

export interface RevenueByCientRow {
  contactId: string;
  displayName: string;
  invoiceCount: number;
  total: number;
}

export type AgeingBucketName =
  | "not_due"
  | "overdue_1_30"
  | "overdue_31_60"
  | "overdue_61_90"
  | "overdue_over_90"
  | "no_due_date";

export interface AgeingBucketRow {
  bucket: AgeingBucketName;
  total: number;
  count: number;
}

export interface OutstandingInvoiceRow {
  id: string;
  invoiceNumber: string | null;
  contactId: string | null;
  contactName: string;
  issueDate: string;
  dueDate: string | null;
  currencyCode: string;
  /** Remaining balance in the document's own currency. */
  balanceOriginal: number;
  /** Remaining balance in the base currency. */
  balance: number;
  daysOverdue: number;
}

export interface ExpenseByCategoryRow {
  categoryId: string;
  category: string;
  total: number;
  /** Number of expenses in the category. */
  count: number;
  percentage: number;
}

export interface VatLineRow {
  rate: number;
  label: string;
  taxableBase: number;
  vatAmount: number;
}

export interface DashboardData {
  revenue: KpiData;
  expenses: KpiData;
  // The second line of these two cards holds numbers; the client words it with
  // the user's number format.
  outstanding: Omit<KpiData, "secondary"> & {
    count: number;
    overdueCount: number;
    overdueTotal: number;
  };
  netProfit: Omit<KpiData, "secondary"> & { marginPercent: number | null };
  cashFlow: { revenue: TimeBucketRow[]; expenses: TimeBucketRow[] };
  /** The largest clients, for the chart, with their share of all clients. */
  revenueByClient: (RevenueByCientRow & { share: number | null })[];
  expensesByCategory: ExpenseByCategoryRow[];
  period: PeriodKey;
  /** Expenses are shown without VAT (the business reclaims it). */
  expensesExcludeVat: boolean;
  /** What the change percentages compare with; null when there are none. */
  comparisonLabel: string | null;
}

export interface PnlReportData {
  revenue: {
    total: number;
    byClient: RevenueByCientRow[];
    byPeriod: TimeBucketRow[];
  };
  expenses: {
    total: number;
    byCategory: ExpenseByCategoryRow[];
  };
  netProfit: number;
  profitMargin: number;
  /** Expenses are shown without VAT (the business reclaims it). */
  expensesExcludeVat: boolean;
  comparison: {
    revenueChange: number | null;
    expenseChange: number | null;
    profitChange: number | null;
    /** The period has not ended yet, so the figures are the part so far. */
    periodRunning: boolean;
  };
}

export interface VatReportData {
  output: VatLineRow[];
  input: VatLineRow[];
  totalOutput: number;
  totalInput: number;
  netPayable: number;
}
