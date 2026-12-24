import { z } from "zod";
import type { Db } from "@opentab/db";
import {
  comparisonRange,
  getExpenseTotal,
  getExpensesByCategory,
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  getVatPosition,
  percentChange,
  pnlToCsv,
  resolvePeriod,
  resolveReclaimsVat,
  timeBucket,
  type PeriodPreset,
} from "@/lib/reports";
import { getCountryProvider } from "@/lib/country";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { todayFor, type ExecutionContext } from "../core/context";
import { CapabilityError } from "../core/errors";
import { pnlReportSchema, vatReportSchema } from "./report-schemas";

const REPORT_PRESETS: Record<string, PeriodPreset> = {
  month: "this_month",
  lastMonth: "last_month",
  quarter: "this_quarter",
  year: "this_year",
  lastYear: "last_year",
};

const reportPresetSchema = z.enum([
  "month",
  "lastMonth",
  "quarter",
  "year",
  "lastYear",
]);

/**
 * First and last day (YYYY-MM-DD) of a report date button, worked out from
 * today's date in the user's time zone, the same rule the chat tools use.
 */
function reportPeriod(
  ctx: ExecutionContext,
  preset: z.infer<typeof reportPresetSchema>,
): { start: string; end: string } {
  const { start, end } = resolvePeriod(
    { period: REPORT_PRESETS[preset] },
    todayFor(ctx),
  );
  return { start, end };
}

async function pnlReport(
  ctx: ExecutionContext,
  startDate: string,
  endDate: string,
) {
  const orgId = ctx.principal.orgId;
  const db = ctx.db as Db;
  const today = todayFor(ctx);

  const start = new Date(startDate);
  const end = new Date(endDate);
  const { start: prevStart, end: prevEnd } = comparisonRange({ start, end });

  const bucket = timeBucket("month");

  const [rev, revByClient, revByPeriod, exp, expByCat, expensesExcludeVat] =
    await Promise.all([
      getRevenue(orgId, start, end, db),
      getRevenueByClient(orgId, start, end, db),
      getRevenueByPeriod(orgId, start, end, bucket, db),
      getExpenseTotal(orgId, start, end, db),
      getExpensesByCategory(orgId, start, end, db),
      resolveReclaimsVat(orgId, db),
    ]);

  const [prevRev, prevExp] = await Promise.all([
    getRevenue(orgId, prevStart, prevEnd, db),
    getExpenseTotal(orgId, prevStart, prevEnd, db),
  ]);

  const netProfit = rev.total - exp.total;
  const prevNetProfit = prevRev.total - prevExp.total;
  const profitMargin = rev.total > 0 ? (netProfit / rev.total) * 100 : 0;

  return {
    revenue: {
      total: rev.total,
      byClient: revByClient,
      byPeriod: revByPeriod,
    },
    expenses: {
      total: exp.total,
      byCategory: expByCat,
    },
    netProfit,
    profitMargin,
    expensesExcludeVat,
    comparison: {
      revenueChange: percentChange(rev.total, prevRev.total),
      expenseChange: percentChange(exp.total, prevExp.total),
      profitChange: percentChange(netProfit, prevNetProfit),
      // The last day is still running until it is over.
      periodRunning: endDate >= today,
    },
  };
}

const reportEntity = defineEntity({
  name: "report",
  title: "Report",
  description: "The profit and loss and VAT reports of the report pages.",
  singleton: true,
});

const rangeInput = z.object({
  startDate: z.string().date(),
  endDate: z.string().date(),
});

const base = {
  entity: "report",
  operation: "act",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
} as const;

const resolveReportPeriod = defineCapability({
  ...base,
  name: "resolve_report_period",
  action: "resolve_period",
  title: "Resolve a report period",
  description: "First and last day of a report date button.",
  input: z.object({ preset: reportPresetSchema }),
  output: z.object({ start: z.string(), end: z.string() }),
  handler: async (ctx, { preset }) => reportPeriod(ctx, preset),
});

const getPnlReport = defineCapability({
  ...base,
  name: "get_pnl_report",
  action: "pnl",
  title: "Profit and loss report",
  description: "Revenue, expenses and profit for a date range.",
  input: rangeInput,
  output: pnlReportSchema,
  handler: (ctx, { startDate, endDate }) => pnlReport(ctx, startDate, endDate),
});

const exportPnlCsv = defineCapability({
  ...base,
  name: "export_pnl_csv",
  action: "export_pnl_csv",
  title: "Profit and loss CSV",
  description: "The profit and loss report of a date range as CSV text.",
  input: rangeInput,
  output: z.object({ csv: z.string() }),
  handler: async (ctx, { startDate, endDate }) => ({
    csv: pnlToCsv(await pnlReport(ctx, startDate, endDate)),
  }),
});

const getVatReport = defineCapability({
  ...base,
  name: "get_vat_report",
  action: "vat",
  title: "VAT report",
  description: "Output and input VAT for a date range.",
  input: rangeInput,
  output: vatReportSchema,
  handler: async (ctx, { startDate, endDate }) => {
    const provider = getCountryProvider(ctx.org.countryCode);
    if (!provider.capabilities.vatReport) {
      throw new CapabilityError(
        "invalid_state",
        "VAT report not available for this country",
      );
    }
    return getVatPosition(
      ctx.principal.orgId,
      new Date(startDate),
      new Date(endDate),
      new Map(provider.vatRates.map((vr) => [vr.rate, vr.label])),
      ctx.db as Db,
    );
  },
});

export const reportArea = {
  entities: [reportEntity],
  capabilities: [resolveReportPeriod, getPnlReport, exportPnlCsv, getVatReport],
};
