import { z } from "zod";
import {
  OUTSTANDING_BASIS,
  describeBasis,
  getOutstanding,
  getOutstandingAgeing,
  listOutstandingInvoices,
} from "@/lib/reports";
import { metaSchema, buildMeta } from "./meta";
import { todayInZone } from "@/lib/reports";
import { sanitizeUntrusted, untrustedText } from "@/lib/security";
import { defineCapability } from "../../core/define";
import { roundMoney } from "./shared";

const BUCKETS = [
  "not_due",
  "overdue_1_30",
  "overdue_31_60",
  "overdue_61_90",
  "overdue_over_90",
  "no_due_date",
] as const;

const BUCKET_DAYS: Record<
  (typeof BUCKETS)[number],
  [number | null, number | null]
> = {
  not_due: [null, null],
  overdue_1_30: [1, 30],
  overdue_31_60: [31, 60],
  overdue_61_90: [61, 90],
  overdue_over_90: [91, null],
  no_due_date: [null, null],
};

const inputSchema = z.strictObject({
  filter: z.enum(["all", "overdue"]).default("all"),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).max(5000).default(0),
});

const outputSchema = z.object({
  currency: z.string().length(3),
  totals: z.object({
    outstanding: z.number(),
    overdue: z.number(),
    count: z.number().int(),
    overdueCount: z.number().int(),
  }),
  ageing: z.array(
    z.object({
      bucket: z.enum(BUCKETS),
      minDaysOverdue: z.number().int().nullable(),
      maxDaysOverdue: z.number().int().nullable(),
      total: z.number(),
      count: z.number().int(),
    }),
  ),
  invoices: z.array(
    z.object({
      id: z.uuid(),
      number: untrustedText(80).nullable(),
      client: untrustedText(80),
      issueDate: z.iso.date(),
      dueDate: z.iso.date().nullable(),
      daysOverdue: z.number().int(),
      balance: z.number(),
      balanceOriginal: z.number(),
      currencyCode: z.string().length(3),
    }),
  ),
  page: z.object({
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    hasMore: z.boolean(),
  }),
  meta: metaSchema,
});

export const listUnpaidInvoices = defineCapability({
  name: "list_unpaid_invoices",
  entity: "insight",
  operation: "act",
  action: "list_unpaid_invoices",
  target: "entity",
  effect: "read",
  risk: "R0",
  permission: "books.read",
  surfaces: ["web", "agent", "mcp"],
  title: "Unpaid invoices",
  description:
    "Invoices that are still unpaid, oldest due date first, with ageing buckets. Overdue means the due date is before today (in the user's time zone) and a balance remains; due today is not overdue. " +
    "Payment status is the user's own status: nothing here comes from a bank. filter=overdue narrows the invoices list only; totals and ageing always cover every unpaid invoice. " +
    describeBasis(OUTSTANDING_BASIS),
  input: inputSchema,
  output: outputSchema,
  handler: async (ctx, input) => {
    const today = todayInZone(ctx.now(), ctx.org.timeZone);
    const [totals, ageing, list] = await Promise.all([
      getOutstanding(ctx.principal.orgId, ctx.db, { today }),
      getOutstandingAgeing(ctx.principal.orgId, today, ctx.db),
      listOutstandingInvoices(
        ctx.principal.orgId,
        {
          today,
          filter: input.filter,
          limit: input.limit,
          offset: input.offset,
        },
        ctx.db,
      ),
    ]);
    const invoices = list.rows.map((r) => ({
      id: r.id,
      number:
        r.invoiceNumber == null ? null : sanitizeUntrusted(r.invoiceNumber),
      client: sanitizeUntrusted(r.contactName),
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      daysOverdue: r.daysOverdue,
      balance: roundMoney(r.balance),
      balanceOriginal: roundMoney(r.balanceOriginal),
      currencyCode: r.currencyCode,
    }));
    return {
      currency: ctx.org.baseCurrency,
      totals: {
        outstanding: roundMoney(totals.total),
        overdue: roundMoney(totals.overdueTotal),
        count: totals.count,
        overdueCount: totals.overdueCount,
      },
      ageing: ageing.map((a) => ({
        bucket: a.bucket,
        minDaysOverdue: BUCKET_DAYS[a.bucket][0],
        maxDaysOverdue: BUCKET_DAYS[a.bucket][1],
        total: roundMoney(a.total),
        count: a.count,
      })),
      invoices,
      page: {
        total: list.total,
        limit: input.limit,
        offset: input.offset,
        hasMore: input.offset + invoices.length < list.total,
      },
      meta: await buildMeta(
        ctx,
        OUTSTANDING_BASIS,
        invoices.map((i) => ({
          type: "invoice" as const,
          id: i.id,
          label: i.number ?? "",
        })),
        list.total,
      ),
    };
  },
});
