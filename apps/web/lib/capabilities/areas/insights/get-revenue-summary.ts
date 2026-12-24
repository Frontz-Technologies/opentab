import { z } from "zod";
import {
  REVENUE_BASIS,
  describeBasis,
  getRevenue,
  getRevenueByPeriod,
} from "@/lib/reports";
import { metaSchema, buildMeta } from "./meta";
import { monthsBetween } from "@/lib/reports";
import { defineCapability } from "../../core/define";
import {
  periodFor,
  periodInputShape,
  periodOutputSchema,
  percentOf,
  roundMoney,
  utcDate,
} from "./shared";

const inputSchema = z.strictObject(periodInputShape);

const outputSchema = z.object({
  period: periodOutputSchema,
  currency: z.string().length(3),
  total: z.number(),
  invoiceCount: z.number().int(),
  comparison: z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    total: z.number(),
    invoiceCount: z.number().int(),
    deltaAmount: z.number(),
    /** Null when the comparison total is zero or negative. */
    deltaPercent: z.number().nullable(),
  }),
  series: z.array(z.object({ month: z.string(), total: z.number() })),
  meta: metaSchema,
});

export const getRevenueSummary = defineCapability({
  name: "get_revenue_summary",
  entity: "insight",
  operation: "act",
  action: "get_revenue_summary",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Revenue summary",
  description:
    "Revenue for a period (this_month, last_month, this_quarter, last_quarter, ytd, this_year, last_year or custom from/to), compared with the same dates one year earlier, with a monthly series. " +
    "deltaPercent is null when the earlier period has no revenue: say there is nothing to compare, do not invent a figure. " +
    describeBasis(REVENUE_BASIS),
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    const p = periodFor(ctx, input);
    const [cur, prev, buckets] = await Promise.all([
      getRevenue(ctx.principal.orgId, utcDate(p.start), utcDate(p.end), ctx.db),
      getRevenue(
        ctx.principal.orgId,
        utcDate(p.compare.start),
        utcDate(p.compare.end),
        ctx.db,
      ),
      getRevenueByPeriod(
        ctx.principal.orgId,
        utcDate(p.start),
        utcDate(p.end),
        "month",
        ctx.db,
      ),
    ]);
    const byMonth = new Map(
      buckets.map((b) => [b.bucket.slice(0, 7), b.total]),
    );
    const total = roundMoney(cur.total);
    const previous = roundMoney(prev.total);
    return {
      period: { preset: p.preset, start: p.start, end: p.end },
      currency: ctx.org.baseCurrency,
      total,
      invoiceCount: cur.count,
      comparison: {
        start: p.compare.start,
        end: p.compare.end,
        total: previous,
        invoiceCount: prev.count,
        deltaAmount: roundMoney(total - previous),
        deltaPercent: percentOf(total - previous, previous),
      },
      series: monthsBetween(p.start, p.end).map((month) => ({
        month,
        total: roundMoney(byMonth.get(month) ?? 0),
      })),
      meta: await buildMeta(
        ctx,
        REVENUE_BASIS,
        [
          {
            type: "invoices",
            id: `issued:${p.start}..${p.end}`,
            label: `${cur.count} invoices`,
          },
        ],
        cur.count,
      ),
    };
  },
});
