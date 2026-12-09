import { z } from "zod";
import {
  REVENUE_BASIS,
  describeBasis,
  getRevenue,
  getRevenueByClient,
} from "@/lib/reports";
import { metaSchema, buildMeta } from "../meta";
import { sanitizeUntrusted, untrustedText } from "../sanitize";
import { defineCatalogueTool } from "../types";
import {
  periodFor,
  periodInputShape,
  periodOutputSchema,
  percentOf,
  roundMoney,
  utcDate,
} from "./shared";

const MAX_LIMIT = 25;
const TOP_N = 3;

const inputSchema = z.object({
  ...periodInputShape,
  limit: z.number().int().min(1).max(MAX_LIMIT).default(10),
});

const share = z.number().nullable();

const outputSchema = z.object({
  period: periodOutputSchema,
  currency: z.string().length(3),
  total: z.number(),
  clients: z.array(
    z.object({
      contactId: z.string(),
      name: untrustedText(80),
      invoiceCount: z.number().int(),
      total: z.number(),
      share,
    }),
  ),
  otherTotal: z.number(),
  otherShare: share,
  top1Share: share,
  top3Share: share,
  meta: metaSchema,
});

export const listTopClients = defineCatalogueTool({
  name: "list_top_clients",
  title: "Top clients by revenue",
  description:
    `Clients ranked by revenue for a period, with each client's share of total revenue, plus top-1 and top-3 share (limit 1 to ${MAX_LIMIT}, default 10). top3Share is the three largest clients whatever the limit (all of them when there are fewer than three). ` +
    "Shares are percentages of the revenue total and are null when that total is not positive. otherTotal is the revenue of clients cut off by the limit (it can be negative). " +
    describeBasis(REVENUE_BASIS),
  inputSchema,
  outputSchema,
  annotations: {
    readOnlyHint: true,
    openWorldHint: false,
    idempotentHint: true,
  },
  handler: async (ctx, input) => {
    const p = periodFor(ctx, input);
    const start = utcDate(p.start);
    const end = utcDate(p.end);
    const [revenue, rows] = await Promise.all([
      getRevenue(ctx.orgId, start, end, ctx.db),
      getRevenueByClient(ctx.orgId, start, end, ctx.db, {
        // At least three rows, so top3Share does not depend on the limit.
        limit: Math.max(input.limit, TOP_N),
      }),
    ]);

    const total = roundMoney(revenue.total);
    const ranked = rows.map((c) => ({
      contactId: c.contactId,
      name: sanitizeUntrusted(c.displayName),
      invoiceCount: c.invoiceCount,
      total: roundMoney(c.total),
      share: percentOf(c.total, total),
    }));
    const clients = ranked.slice(0, input.limit);
    const listedTotal = clients.reduce((s, c) => s + c.total, 0);
    const top3 = ranked.slice(0, TOP_N).reduce((s, c) => s + c.total, 0);
    const otherTotal = roundMoney(total - listedTotal);

    return {
      period: { preset: p.preset, start: p.start, end: p.end },
      currency: ctx.baseCurrency,
      total,
      clients,
      otherTotal,
      otherShare: percentOf(otherTotal, total),
      top1Share: clients.length > 0 ? clients[0].share : null,
      top3Share: clients.length > 0 ? percentOf(top3, total) : null,
      meta: await buildMeta(
        ctx,
        REVENUE_BASIS,
        clients.map((c) => ({
          type: "contact" as const,
          id: c.contactId,
          label: c.name,
        })),
        revenue.count,
      ),
    };
  },
});
