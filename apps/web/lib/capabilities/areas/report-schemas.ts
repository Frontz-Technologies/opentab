import { z } from "zod";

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
