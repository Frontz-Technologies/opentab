"use server";

import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/session";
import { getToolContext, todayInZone } from "@/lib/tool-catalogue";
import type { DashboardData, PeriodKey } from "@/lib/reports/types";
import {
  periodToDateRange,
  previousPeriodRange,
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
import { resolveReclaimsVat } from "@/lib/reports";
import { getCachedOrCompute } from "@/lib/reports/cache";
import { generateInsights } from "@/lib/reports/insights";
import type { InsightCard } from "@/lib/reports/insights/types";
import { formatCurrencyCompact } from "@/lib/utils";

function changePercent(
  current: number,
  previous: number | null,
): number | null {
  if (previous === null || previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function formatEur(n: number): string {
  // Inline banner uses. Same compact rule as KPI cards so a six-figure
  // overdue total does not wrap the banner on mobile.
  return formatCurrencyCompact(n, "EUR");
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

  return getCachedOrCompute(
    `reports:${orgId}:dashboard:${period}:${startKey}:${endKey}`,
    async () => {
      const prevRange = previousPeriodRange(period, today);
      const bucket = timeBucket(period);

      // Use Promise.allSettled to prevent one failed query from crashing the dashboard
      const results = await Promise.allSettled([
        getRevenue(orgId, start, end),
        getExpenseTotal(orgId, start, end),
        getOutstanding(orgId),
        prevRange
          ? getRevenue(orgId, prevRange.start, prevRange.end)
          : Promise.resolve(null),
        prevRange
          ? getExpenseTotal(orgId, prevRange.start, prevRange.end)
          : Promise.resolve(null),
        getCashFlowData(orgId, start, end, bucket),
        getRevenueByClient(orgId, start, end),
        getExpensesByCategory(orgId, start, end),
        resolveReclaimsVat(orgId),
      ]);

      const settled = <T>(r: PromiseSettledResult<T>, fallback: T): T =>
        r.status === "fulfilled" ? r.value : fallback;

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
      const revenueByClient = settled(results[6], []);
      const expensesByCategory = settled(results[7], []);
      const expensesExcludeVat = settled(results[8], false);

      const netProfit = rev.total - exp.total;
      const prevNetProfit =
        prevRev && prevExp ? prevRev.total - prevExp.total : null;

      const data: DashboardData = {
        revenue: {
          value: rev.total,
          previousValue: prevRev?.total ?? null,
          changePercent: changePercent(rev.total, prevRev?.total ?? null),
          secondary: t("invoicesCount", { count: rev.count }),
        },
        expenses: {
          value: exp.total,
          previousValue: prevExp?.total ?? null,
          changePercent: changePercent(exp.total, prevExp?.total ?? null),
          secondary: t("expensesCount", { count: exp.count }),
        },
        outstanding: {
          value: outstanding.total,
          previousValue: null,
          changePercent: null,
          secondary: `${
            outstanding.overdueCount > 0
              ? t("overdueCount", {
                  count: outstanding.overdueCount,
                  total: formatEur(outstanding.overdueTotal),
                })
              : t("pendingCount", { count: outstanding.count })
          } · ${t("outstandingVatHint")}`,
        },
        netProfit: {
          value: netProfit,
          previousValue: prevNetProfit,
          changePercent: changePercent(netProfit, prevNetProfit),
          secondary:
            rev.total > 0
              ? t("marginLabel", {
                  value: ((netProfit / rev.total) * 100).toFixed(1),
                })
              : "",
        },
        cashFlow,
        revenueByClient,
        expensesByCategory,
        period,
        expensesExcludeVat,
      };

      const insights = generateInsights({
        revenue: {
          total: rev.total,
          previousTotal: prevRev?.total ?? null,
        },
        expenses: {
          total: exp.total,
          previousTotal: prevExp?.total ?? null,
          byCategory: expensesByCategory,
        },
        outstanding: {
          total: outstanding.total,
          overdueTotal: outstanding.overdueTotal,
          overdueCount: outstanding.overdueCount,
        },
        revenueByClient,
        countryCode: session.org.countryCode,
        period,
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
  const [rev, exp] = await Promise.all([
    getRevenue(orgId, farPast, farFuture),
    getExpenseTotal(orgId, farPast, farFuture),
  ]);
  return rev.count > 0 || exp.count > 0;
}
