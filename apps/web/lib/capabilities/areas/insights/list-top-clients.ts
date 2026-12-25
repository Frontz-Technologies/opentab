import { z } from "zod";
import {
  REVENUE_BASIS,
  describeBasis,
  getRevenue,
  clientShare,
  getRevenueByClient,
  isPositiveTotal,
  positiveTotalOf,
} from "@/lib/reports";
import { metaSchema, buildMeta } from "./meta";
import { sanitizeUntrusted, untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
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
/** Most clients read per call. Past it, the smallest clients drop out of the shares. */
const MAX_CLIENTS_READ = 10_000;

const inputSchema = z.strictObject({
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

export const listTopClients = defineCapability({
  name: "list_top_clients",
  entity: "insight",
  operation: "act",
  action: "list_top_clients",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Top clients by revenue",
  description:
    `Clients ranked by revenue for a period, with each client's share, plus top-1 and top-3 share (limit 1 to ${MAX_LIMIT}, default 10). ` +
    "A share is a percentage of the revenue from clients with positive net revenue, so it is always between 0 and 100. It is null for a client whose net revenue is not positive, and for every share when no client has positive net revenue. " +
    "top3Share covers the three largest clients whatever the limit (all of them when there are fewer than three). " +
    "total is the revenue of all clients, credit notes included. otherTotal is the revenue of clients cut off by the limit (it can be negative); otherShare is the share of the cut-off clients with positive net revenue. " +
    describeBasis(REVENUE_BASIS),
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    const p = periodFor(ctx, input);
    const start = utcDate(p.start);
    const end = utcDate(p.end);
    const [revenue, rows] = await Promise.all([
      getRevenue(ctx.principal.orgId, start, end, ctx.db),
      // Every client, so the shares and top3Share do not depend on the limit.
      getRevenueByClient(ctx.principal.orgId, start, end, ctx.db, {
        limit: MAX_CLIENTS_READ,
      }),
    ]);

    const total = roundMoney(revenue.total);
    // Shares are of the revenue of clients with positive net revenue, so a
    // client with credit notes only does not push a share above 100.
    const positive = (c: { total: number }) => isPositiveTotal(c.total);
    const sum = (list: { total: number }[]) =>
      roundMoney(list.reduce((s, c) => s + c.total, 0));
    const positiveTotal = positiveTotalOf(rows.map((c) => c.total));
    const ranked = rows.map((c) => ({
      contactId: c.contactId,
      displayName: c.displayName,
      invoiceCount: c.invoiceCount,
      total: roundMoney(c.total),
      share: clientShare(c.total, positiveTotal),
    }));
    const clients = ranked
      .slice(0, input.limit)
      .map(({ displayName, ...c }) => ({
        ...c,
        name: sanitizeUntrusted(displayName),
      }));
    const otherTotal = roundMoney(total - sum(clients));
    const otherPositiveTotal = roundMoney(
      positiveTotal - sum(clients.filter(positive)),
    );
    const top3Total = sum(ranked.slice(0, TOP_N).filter(positive));

    return {
      period: { preset: p.preset, start: p.start, end: p.end },
      currency: ctx.org.baseCurrency,
      total,
      clients,
      otherTotal,
      otherShare: percentOf(otherPositiveTotal, positiveTotal),
      top1Share: clients.length > 0 ? clients[0].share : null,
      top3Share:
        clients.length > 0 ? percentOf(top3Total, positiveTotal) : null,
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
