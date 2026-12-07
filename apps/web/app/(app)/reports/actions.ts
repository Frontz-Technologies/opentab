"use server";

import { z } from "zod";
import { getSession } from "@/lib/session";
import type { PnlReportData, VatReportData } from "@/lib/reports/types";
import { comparisonRange, timeBucket } from "@/lib/reports/periods";
import {
  getRevenue,
  getRevenueByClient,
  getRevenueByPeriod,
  getExpenseTotal,
  getExpensesByCategory,
  getOutputVat,
  getInputVat,
} from "@/lib/reports/queries";
import { percentChange, resolveReclaimsVat } from "@/lib/reports";
import { getCountryProvider } from "@/lib/country";
import {
  getToolContext,
  resolvePeriod,
  todayInZone,
  type PeriodPreset,
} from "@/lib/tool-catalogue";
import { pnlToCsv } from "@/lib/reports/export/csv";

const dateSchema = z.string().date();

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
export async function resolveReportPeriod(
  preset: z.infer<typeof reportPresetSchema>,
): Promise<{ start: string; end: string }> {
  const key = reportPresetSchema.parse(preset);
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const ctx = await getToolContext(session);
  const { start, end } = resolvePeriod(
    { period: REPORT_PRESETS[key] },
    todayInZone(ctx.now(), ctx.timeZone),
  );
  return { start, end };
}

export async function getPnlReport(
  startDate: string,
  endDate: string,
): Promise<PnlReportData> {
  dateSchema.parse(startDate);
  dateSchema.parse(endDate);

  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const orgId = session.org.id;
  const ctx = await getToolContext(session);
  const today = todayInZone(ctx.now(), ctx.timeZone);

  const start = new Date(startDate);
  const end = new Date(endDate);
  const { start: prevStart, end: prevEnd } = comparisonRange({ start, end });

  const bucket = timeBucket("month");

  const [rev, revByClient, revByPeriod, exp, expByCat, expensesExcludeVat] =
    await Promise.all([
      getRevenue(orgId, start, end),
      getRevenueByClient(orgId, start, end),
      getRevenueByPeriod(orgId, start, end, bucket),
      getExpenseTotal(orgId, start, end),
      getExpensesByCategory(orgId, start, end),
      resolveReclaimsVat(orgId),
    ]);

  const [prevRev, prevExp] = await Promise.all([
    getRevenue(orgId, prevStart, prevEnd),
    getExpenseTotal(orgId, prevStart, prevEnd),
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

export async function exportPnlCsv(
  startDate: string,
  endDate: string,
): Promise<string> {
  const data = await getPnlReport(startDate, endDate);
  return pnlToCsv(data);
}

export async function getVatReport(
  startDate: string,
  endDate: string,
): Promise<VatReportData> {
  dateSchema.parse(startDate);
  dateSchema.parse(endDate);

  const session = await getSession();
  if (!session) throw new Error("Unauthorized");

  const provider = getCountryProvider(session.org.countryCode);
  if (!provider.capabilities.vatReport) {
    throw new Error("VAT report not available for your country");
  }

  const orgId = session.org.id;
  const start = new Date(startDate);
  const end = new Date(endDate);

  const [output, input] = await Promise.all([
    getOutputVat(orgId, start, end),
    getInputVat(orgId, start, end),
  ]);

  // Map rate labels from provider's vatRates
  const rateLabels = new Map(
    provider.vatRates.map((vr) => [vr.rate, vr.label]),
  );
  const labeledOutput = output.map((row) => ({
    ...row,
    label: rateLabels.get(row.rate) ?? `${row.rate}%`,
  }));
  const labeledInput = input.map((row) => ({
    ...row,
    label: rateLabels.get(row.rate) ?? `${row.rate}%`,
  }));

  const totalOutput = output.reduce((s, r) => s + r.vatAmount, 0);
  const totalInput = input.reduce((s, r) => s + r.vatAmount, 0);

  return {
    output: labeledOutput,
    input: labeledInput,
    totalOutput,
    totalInput,
    netPayable: totalOutput - totalInput,
  };
}
