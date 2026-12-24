import { z } from "zod";

export const insightCardSchema = z.object({
  id: z.string(),
  type: z.enum(["info", "risk", "success"]),
  icon: z.string(),
  titleKey: z.string(),
  descriptionKey: z.string(),
  values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  money: z
    .record(z.string(), z.object({ amount: z.number(), currency: z.string() }))
    .optional(),
  percent: z.record(z.string(), z.number()).optional(),
  action: z.object({ labelKey: z.string(), href: z.string() }).optional(),
});

const revenueByClient = z.object({
  contactId: z.string(),
  displayName: z.string(),
  invoiceCount: z.number(),
  total: z.number(),
});

const expenseByCategory = z.object({
  categoryId: z.string(),
  category: z.string(),
  total: z.number(),
  count: z.number(),
  percentage: z.number(),
});

const bucketRow = z.object({ bucket: z.string(), total: z.number() });

const vatLine = z.object({
  rate: z.number(),
  label: z.string(),
  taxableBase: z.number(),
  vatAmount: z.number(),
});

export const pnlReportSchema = z.object({
  revenue: z.object({
    total: z.number(),
    byClient: z.array(revenueByClient),
    byPeriod: z.array(bucketRow),
  }),
  expenses: z.object({
    total: z.number(),
    byCategory: z.array(expenseByCategory),
  }),
  netProfit: z.number(),
  profitMargin: z.number(),
  expensesExcludeVat: z.boolean(),
  comparison: z.object({
    revenueChange: z.number().nullable(),
    expenseChange: z.number().nullable(),
    profitChange: z.number().nullable(),
    periodRunning: z.boolean(),
  }),
});

export const vatReportSchema = z.object({
  output: z.array(vatLine),
  input: z.array(vatLine),
  totalOutput: z.number(),
  totalInput: z.number(),
  netPayable: z.number(),
});

const kpi = {
  value: z.number(),
  previousValue: z.number().nullable(),
  changePercent: z.number().nullable(),
  unavailable: z.boolean().optional(),
};

export const dashboardDataSchema = z.object({
  revenue: z.object({ ...kpi, secondary: z.string() }),
  expenses: z.object({ ...kpi, secondary: z.string() }),
  outstanding: z.object({
    ...kpi,
    count: z.number(),
    overdueCount: z.number(),
    overdueTotal: z.number(),
  }),
  netProfit: z.object({ ...kpi, marginPercent: z.number().nullable() }),
  cashFlow: z.object({
    revenue: z.array(bucketRow),
    expenses: z.array(bucketRow),
  }),
  revenueByClient: z.array(
    revenueByClient.extend({ share: z.number().nullable() }),
  ),
  expensesByCategory: z.array(expenseByCategory),
  period: z.enum(["month", "30days", "quarter", "year", "all"]),
  expensesExcludeVat: z.boolean(),
  comparisonLabel: z.string().nullable(),
  insights: z.array(insightCardSchema),
});
