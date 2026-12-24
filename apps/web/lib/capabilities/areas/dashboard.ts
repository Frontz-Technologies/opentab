import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import type { Db } from "@opentab/db";
import { organisations } from "@opentab/db/schema";
import {
  comparisonRange,
  generateInsights,
  getCachedOrCompute,
  getCashFlowData,
  getExpenseTotal,
  getExpensesByCategory,
  getOutstanding,
  getRevenue,
  getRevenueByClient,
  percentChange,
  periodToDateRange,
  resolveReclaimsVat,
  timeBucket,
  withClientShares,
  type DashboardData,
  type PeriodKey,
} from "@/lib/reports";
import { createLogger } from "@/lib/logging";
import { defineCapability } from "../core/define";
import { defineEntity } from "../core/entities";
import { todayFor, type ExecutionContext } from "../core/context";
import { loadVatCardData } from "./dashboard-vat-card";
import { dashboardDataSchema } from "./report-schemas";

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
  "vat",
];

/**
 * Says which queries failed, and reports each once: its name and error class,
 * never figures.
 */
function logFailures(
  orgId: string,
  results: readonly PromiseSettledResult<unknown>[],
) {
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

/**
 * Runs one query in a savepoint of the transaction. A query that fails rolls
 * back alone, so the other cards still load; a plain failed statement would
 * leave the whole transaction aborted.
 */
async function settle<T>(
  db: Db,
  run: (conn: Db) => Promise<T>,
): Promise<PromiseSettledResult<T>> {
  try {
    return {
      status: "fulfilled",
      value: await db.transaction((tx) => run(tx as unknown as Db)),
    };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

/** Runs every card query in turn, so one failed query cannot crash the dashboard. */
async function runQueries(
  ctx: ExecutionContext,
  org: { vatRegistered: boolean | null },
  q: {
    start: Date;
    end: Date;
    prevRange: ReturnType<typeof comparisonRange> | null;
    bucket: ReturnType<typeof timeBucket>;
    today: string;
  },
) {
  const { start, end, prevRange } = q;
  const db = ctx.db;
  const orgId = ctx.principal.orgId;
  const reclaims = await settle(db, (c) => resolveReclaimsVat(orgId, c));
  // Right after the reclaim check, whose answer it reuses.
  const vat = await settle(db, (c) =>
    loadVatCardData(
      { ...ctx, db: c },
      { ...org, countryCode: ctx.org.countryCode },
      reclaims.status === "fulfilled" ? reclaims.value : undefined,
    ),
  );
  return [
    await settle(db, (c) => getRevenue(orgId, start, end, c)),
    await settle(db, (c) => getExpenseTotal(orgId, start, end, c)),
    await settle(db, (c) => getOutstanding(orgId, c, { today: q.today })),
    await settle(db, async (c) =>
      prevRange ? getRevenue(orgId, prevRange.start, prevRange.end, c) : null,
    ),
    await settle(db, async (c) =>
      prevRange
        ? getExpenseTotal(orgId, prevRange.start, prevRange.end, c)
        : null,
    ),
    await settle(db, (c) => getCashFlowData(orgId, start, end, q.bucket, c)),
    await settle(db, (c) =>
      getRevenueByClient(orgId, start, end, c, { limit: ALL_CLIENTS }),
    ),
    await settle(db, (c) => getExpensesByCategory(orgId, start, end, c)),
    reclaims,
    vat,
  ] as const;
}

async function buildDashboard(ctx: ExecutionContext, period: PeriodKey) {
  const orgId = ctx.principal.orgId;
  const t = await getTranslations("dashboard");
  const [org] = await ctx.db
    .select({ vatRegistered: organisations.vatRegistered })
    .from(organisations)
    .where(eq(organisations.id, orgId));
  const today = todayFor(ctx);
  const { start, end } = periodToDateRange(period, today);
  const startKey = start.toISOString().slice(0, 10);
  const endKey = end.toISOString().slice(0, 10);

  const prevRange = period === "all" ? null : comparisonRange({ start, end });
  // A running period (the last day included) is compared whole with the same
  // dates last year, so the figure so far is smaller. The last 30 days end today
  // by definition and are not treated as running.
  const unfinished = period !== "30days" && endKey >= today;
  const comparisonLabel = prevRange
    ? t(unfinished ? "comparedWithSoFar" : "comparedWith")
    : null;

  return getCachedOrCompute(
    `reports:${orgId}:dashboard:${period}:${startKey}:${endKey}:${today}`,
    async () => {
      const bucket = timeBucket(period);

      const results = await runQueries(ctx, org ?? { vatRegistered: null }, {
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
      const vat = settled(results[9], null);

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
        countryCode: ctx.org.countryCode,
        currency: ctx.org.baseCurrency,
        vatRegistered: org?.vatRegistered !== false,
        vat,
        period,
        today,
        periodUnfinished: unfinished,
      });

      return { ...data, insights };
    },
  );
}

async function hasData(ctx: ExecutionContext): Promise<boolean> {
  const orgId = ctx.principal.orgId;
  const farPast = new Date(2000, 0, 1);
  const farFuture = new Date(2100, 0, 1);
  // A query that fails counts as "has data": the cards then show their own
  // error state, not the empty-account page.
  const results = [
    await settle(ctx.db, (c) => getRevenue(orgId, farPast, farFuture, c)),
    await settle(ctx.db, (c) => getExpenseTotal(orgId, farPast, farFuture, c)),
  ];
  logFailures(orgId, results);
  return results.some((r) => r.status === "rejected" || r.value.count > 0);
}

const dashboardEntity = defineEntity({
  name: "dashboard",
  title: "Dashboard",
  description: "The figures and insight cards of the start page.",
  singleton: true,
});

const periodSchema = z.enum(["month", "30days", "quarter", "year", "all"]);

const getDashboardData = defineCapability({
  name: "get_dashboard_data",
  entity: "dashboard",
  operation: "get",
  effect: "read",
  title: "Dashboard data",
  description: "The dashboard cards and insights for one period.",
  input: z.object({ period: periodSchema }),
  output: dashboardDataSchema,
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
  handler: (ctx, { period }) => buildDashboard(ctx, period),
});

const hasAnyData = defineCapability({
  name: "has_any_data",
  entity: "dashboard",
  operation: "act",
  action: "has_any_data",
  target: "entity",
  effect: "read",
  title: "Has any data",
  description: "Whether the organisation has any revenue or expense yet.",
  input: z.object({}).strict(),
  output: z.object({ hasData: z.boolean() }),
  risk: "R0",
  permission: "books.read",
  surfaces: ["web"],
  handler: async (ctx) => ({ hasData: await hasData(ctx) }),
});

export const dashboardArea = {
  entities: [dashboardEntity],
  capabilities: [getDashboardData, hasAnyData],
};
