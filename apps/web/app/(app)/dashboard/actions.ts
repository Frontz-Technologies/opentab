"use server";

import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";
import type { DashboardData, PeriodKey } from "@/lib/reports/types";
import {
  periodToDateRange,
  comparisonRange,
  timeBucket,
} from "@/lib/reports/periods";
import {
  getRevenue,
  getExpenseTotal,
  getOutstanding,
  getCashFlowData,
  getRevenueByClient,
  getExpensesByCategory,
} from "@/lib/reports/queries";
import {
  percentChange,
  withClientShares,
  resolveReclaimsVat,
} from "@/lib/reports";
import { getCachedOrCompute } from "@/lib/reports/cache";
import { generateInsights } from "@/lib/reports/insights";
import type { InsightCard } from "@/lib/reports/insights/types";
import { createLogger } from "@/lib/logging";
import { loadVatCardData } from "./vat-card-data";

const log = createLogger("dashboard");

const QUERY_NAMES = [
  "revenue",
  "expenses",
  "outstanding",
  "previousRevenue",
  "previousExpenses",
  "cashFlow",
  "revenueByClient",
  "expensesByCategory",
  "reclaimsVat",
];

/**
 * Says which queries failed, and reports each once: its name and error class,
 * never figures.
 */
function logFailures(orgId: string, results: PromiseSettledResult<unknown>[]) {
  return results.map((r, i) => {
    if (r.status !== "rejected") return false;
    log.error("dashboard query failed", {
      orgId,
      query: QUERY_NAMES[i] ?? `query${i}`,
      errorName: r.reason instanceof Error ? r.reason.name : "Unknown",
    });
    return true;
  });
}

const settled = <T>(r: PromiseSettledResult<T>, fallback: T): T =>
  r.status === "fulfilled" ? r.value : fallback;

/** Last year's total, unless the current one didn't load: nothing to compare. */
const lastYearTotal = (
  currentFailed: boolean,
  prev: { total: number } | null,
) => (currentFailed ? null : (prev?.total ?? null));

/** Most clients read, so shares do not depend on how many the chart shows. Past it, the smallest drop out. */
const ALL_CLIENTS = 10_000;
const CHART_CLIENTS = 10;

/** Runs every card query at once, so one failed query cannot crash the dashboard. */
function runQueries(
  orgId: string,
  q: {
    start: Date;
    end: Date;
    prevRange: ReturnType<typeof comparisonRange> | null;
    bucket: ReturnType<typeof timeBucket>;
    today: string;
  },
) {
  const { start, end, prevRange } = q;
  return Promise.allSettled([
    getRevenue(orgId, start, end),
    getExpenseTotal(orgId, start, end),
    getOutstanding(orgId, undefined, { today: q.today }),
    prevRange
      ? getRevenue(orgId, prevRange.start, prevRange.end)
      : Promise.resolve(null),
    prevRange
      ? getExpenseTotal(orgId, prevRange.start, prevRange.end)
      : Promise.resolve(null),
    getCashFlowData(orgId, start, end, q.bucket),
    getRevenueByClient(orgId, start, end, undefined, { limit: ALL_CLIENTS }),
    getExpensesByCategory(orgId, start, end),
    resolveReclaimsVat(orgId),
  ]);
}

export async function getDashboardData(
  period: PeriodKey,
): Promise<DashboardData & { insights: InsightCard[] }> {
  const session = await getSession();
  if (!session) throw new Error("Unauthorized");
  const orgId = session.org.id;
  const t = await getTranslations("dashboard");

  const ctx = await getToolContext(session);
  const today = todayInZone(ctx.now(), ctx.timeZone);
  const { start, end } = periodToDateRange(period, today);
  const startKey = start.toISOString().slice(0, 10);
  const endKey = end.toISOString().slice(0, 10);

  const prevRange = period === "all" ? null : comparisonRange({ start, end });
  // A month, quarter or year still running is compared whole with the same
  // dates last year, so the figure so far is the smaller one.
  // The last day counts as running until it is over; the last 30 days end
  // today by definition and are compared whole.
  const unfinished = period !== "30days" && endKey >= today;
  const comparisonLabel = prevRange
    ? t(unfinished ? "comparedWithSoFar" : "comparedWith")
    : null;

  return getCachedOrCompute(
    `reports:${orgId}:dashboard:${period}:${startKey}:${endKey}:${today}`,
    async () => {
      const bucket = timeBucket(period);

      const results = await runQueries(orgId, {
        start,
        end,
        prevRange,
        bucket,
        today,
      });
      const failed = logFailures(orgId, results);
      const rev = settled(results[0], { total: 0, count: 0 });
      const exp = settled(results[1], { total: 0, count: 0 });
      const outstanding = settled(results[2], {
        total: 0,
        count: 0,
        overdueTotal: 0,
        overdueCount: 0,
      });
      const prevRev = settled(results[3], null);
      const prevExp = settled(results[4], null);
      const cashFlow = settled(results[5], { revenue: [], expenses: [] });
      const allClients = settled(results[6], []);
      const expensesByCategory = settled(results[7], []);
      const expensesExcludeVat = settled(results[8], false);

      const netProfit = rev.total - exp.total;
      const prevNetProfit =
        prevRev && prevExp ? prevRev.total - prevExp.total : null;

      const data: DashboardData = {
        revenue: {
          value: rev.total,
          previousValue: prevRev?.total ?? null,
          changePercent: percentChange(rev.total, prevRev?.total ?? null),
          secondary: t("invoicesCount", { count: rev.count }),
          unavailable: failed[0],
        },
        expenses: {
          value: exp.total,
          previousValue: prevExp?.total ?? null,
          changePercent: percentChange(exp.total, prevExp?.total ?? null),
          secondary: t("expensesCount", { count: exp.count }),
          unavailable: failed[1],
        },
        outstanding: {
          value: outstanding.total,
          previousValue: null,
          changePercent: null,
          count: outstanding.count,
          overdueCount: outstanding.overdueCount,
          overdueTotal: outstanding.overdueTotal,
          unavailable: failed[2],
        },
        netProfit: {
          value: netProfit,
          previousValue: prevNetProfit,
          changePercent: percentChange(netProfit, prevNetProfit),
          marginPercent: rev.total > 0 ? (netProfit / rev.total) * 100 : null,
          unavailable: failed[0] || failed[1],
        },
        cashFlow,
        revenueByClient: withClientShares(allClients, CHART_CLIENTS),
        expensesByCategory,
        period,
        expensesExcludeVat,
        comparisonLabel,
      };

      const insights = generateInsights({
        revenue: {
          total: rev.total,
          previousTotal: lastYearTotal(failed[0], prevRev),
        },
        expenses: {
          total: exp.total,
          previousTotal: lastYearTotal(failed[1], prevExp),
          byCategory: expensesByCategory,
        },
        outstanding: {
          total: outstanding.total,
          overdueTotal: outstanding.overdueTotal,
          overdueCount: outstanding.overdueCount,
        },
        revenueByClient: allClients,
        countryCode: session.org.countryCode,
        currency: session.org.defaultCurrency,
        vatRegistered: session.org.vatRegistered !== false,
        vat: await loadVatCardData(ctx, session.org),
        period,
        today,
        periodUnfinished: unfinished,
      });

      return { ...data, insights };
    },
  );
}

export async function hasAnyData(): Promise<boolean> {
  const session = await getSession();
  if (!session) return false;
  const orgId = session.org.id;
  const farPast = new Date(2000, 0, 1);
  const farFuture = new Date(2100, 0, 1);
  // A query that fails counts as "has data": the cards then show their own
  // error state, not the empty-account page.
  const results = await Promise.allSettled([
    getRevenue(orgId, farPast, farFuture),
    getExpenseTotal(orgId, farPast, farFuture),
  ]);
  logFailures(orgId, results);
  return results.some((r) => r.status === "rejected" || r.value.count > 0);
}
