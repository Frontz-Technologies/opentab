import { z } from "zod";
import {
  expenseBasis,
  getExpenseTotal,
  getExpensesByCategory,
  resolveReclaimsVat,
} from "@/lib/reports";
import { metaSchema, buildMeta, type CaveatCode } from "./meta";
import { todayInZone } from "@/lib/reports";
import { untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
import { mergeCategoryRows } from "./expense-breakdown-merge";
import {
  periodFor,
  periodInputShape,
  periodOutputSchema,
  percentOf,
  roundMoney,
  utcDate,
} from "./shared";

const MAX_LIMIT = 25;

const inputSchema = z.strictObject({
  ...periodInputShape,
  limit: z.number().int().min(1).max(MAX_LIMIT).default(10),
});

const line = {
  total: z.number(),
  /** Percentage of the period's expenses, as the report pages show it. */
  share: z.number(),
  count: z.number().int(),
  previousTotal: z.number(),
  deltaAmount: z.number(),
  /** Null when the earlier total is zero or negative. */
  deltaPercent: z.number().nullable(),
};

const outputSchema = z.object({
  period: periodOutputSchema,
  currency: z.string().length(3),
  total: z.number(),
  expenseCount: z.number().int(),
  comparison: z.object({
    kind: z.literal("same_dates_previous_year"),
    start: z.iso.date(),
    end: z.iso.date(),
    total: z.number(),
    expenseCount: z.number().int(),
    deltaAmount: z.number(),
    deltaPercent: z.number().nullable(),
  }),
  categories: z.array(
    z.object({ categoryId: z.string(), name: untrustedText(80), ...line }),
  ),
  /** Expenses without a category. Always present, zeros when there are none. */
  uncategorised: z.object(line),
  /** Categories cut off by the limit, plus any rounding remainder. */
  otherTotal: z.number(),
  meta: metaSchema,
});

export const getExpenseBreakdown = defineCapability({
  name: "get_expense_breakdown",
  entity: "insight",
  operation: "act",
  action: "get_expense_breakdown",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Expense breakdown by category",
  description:
    `Expenses for a period (this_month, last_month, this_quarter, last_quarter, ytd, this_year, last_year or custom from/to) split by category (limit 1 to ${MAX_LIMIT}, default 10), compared with the same dates one year earlier. ` +
    "Expenses without a category are in `uncategorised`; otherTotal is the total of the categories cut off by the limit plus any rounding cent, so categories, uncategorised and otherTotal add up to total. " +
    "deltaPercent is null when the earlier total is zero: say there is nothing to compare. " +
    "Amounts exclude VAT when the business reclaims it and include it otherwise (see meta.basis.amounts). " +
    "Every expense dated in the period counts, whatever its state; supplier credit notes synced from the tax office are negative expenses and lower the totals.",
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    const p = periodFor(ctx, input);
    const start = utcDate(p.start);
    const end = utcDate(p.end);
    const cStart = utcDate(p.compare.start);
    const cEnd = utcDate(p.compare.end);
    const [cur, prev, curRows, prevRows, reclaimsVat] = await Promise.all([
      getExpenseTotal(ctx.principal.orgId, start, end, ctx.db),
      getExpenseTotal(ctx.principal.orgId, cStart, cEnd, ctx.db),
      getExpensesByCategory(ctx.principal.orgId, start, end, ctx.db),
      getExpensesByCategory(ctx.principal.orgId, cStart, cEnd, ctx.db),
      resolveReclaimsVat(ctx.principal.orgId, ctx.db),
    ]);
    const merged = mergeCategoryRows(curRows, prevRows, input.limit);
    const total = roundMoney(cur.total);
    const previous = roundMoney(prev.total);
    // Rounded parts can miss the rounded total by a cent: the rest goes to
    // otherTotal, so the parts always add up exactly.
    const cents = (n: number) => Math.round(n * 100);
    const otherTotal =
      (cents(total) -
        merged.categories.reduce((s, c) => s + cents(c.total), 0) -
        cents(merged.uncategorised.total)) /
      100;
    const caveats: CaveatCode[] = ["supplier_credit_notes_partial"];
    if (p.end >= todayInZone(ctx.now(), ctx.org.timeZone)) {
      caveats.push("period_open");
    }
    return {
      period: { preset: p.preset, start: p.start, end: p.end },
      currency: ctx.org.baseCurrency,
      total,
      expenseCount: cur.count,
      comparison: {
        kind: "same_dates_previous_year" as const,
        start: p.compare.start,
        end: p.compare.end,
        total: previous,
        expenseCount: prev.count,
        deltaAmount: roundMoney(total - previous),
        deltaPercent: percentOf(total - previous, previous),
      },
      categories: merged.categories.map((c) => ({
        ...c,
        categoryId: c.categoryId as string,
      })),
      uncategorised: {
        total: merged.uncategorised.total,
        share: merged.uncategorised.share,
        count: merged.uncategorised.count,
        previousTotal: merged.uncategorised.previousTotal,
        deltaAmount: merged.uncategorised.deltaAmount,
        deltaPercent: merged.uncategorised.deltaPercent,
      },
      otherTotal,
      meta: await buildMeta(
        ctx,
        expenseBasis(reclaimsVat),
        [
          {
            type: "expenses",
            id: `dated:${p.start}..${p.end}`,
            label: `${cur.count} expenses`,
          },
        ],
        cur.count,
        caveats,
      ),
    };
  },
});
