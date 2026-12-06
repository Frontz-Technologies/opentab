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
// Rows read before merging renamed clients and cutting to `limit`.
const FETCH_LIMIT = 50;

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
    `Clients ranked by revenue for a period, with each client's share of total revenue, plus top-1 and top-3 share (limit 1 to ${MAX_LIMIT}, default 10). ` +
    "Shares are percentages of the revenue total and are null when that total is not positive. otherTotal is revenue not listed (smaller clients, credit-note-only clients). " +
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
        limit: FETCH_LIMIT,
      }),
    ]);

    // A client renamed between invoices comes back as several rows.
    const merged = new Map<
      string,
      { name: string; total: number; invoiceCount: number }
    >();
    for (const r of rows) {
      const m = merged.get(r.contactId);
      if (m) {
        m.total += r.total;
        m.invoiceCount += r.invoiceCount;
      } else {
        merged.set(r.contactId, {
          name: r.displayName,
          total: r.total,
          invoiceCount: r.invoiceCount,
        });
      }
    }
    const listed = [...merged.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .slice(0, input.limit);

    const total = roundMoney(revenue.total);
    const clients = listed.map(([contactId, c]) => ({
      contactId,
      name: sanitizeUntrusted(c.name),
      invoiceCount: c.invoiceCount,
      total: roundMoney(c.total),
      share: percentOf(c.total, total),
    }));
    const listedTotal = clients.reduce((s, c) => s + c.total, 0);
    const top3 = clients.slice(0, 3).reduce((s, c) => s + c.total, 0);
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
        clients.length,
      ),
    };
  },
});
