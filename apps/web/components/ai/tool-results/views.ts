import { z } from "zod";

// What each card reads from a tool result. Only the fields it shows, and
// loose where a newer tool may add values: a stored result from an older or
// newer tool version that no longer matches fails the parse and the chat
// shows a plain card instead.

const meta = z.object({
  currency: z.string().length(3),
  timeZone: z.string(),
  basis: z.object({
    dateField: z.string(),
    amounts: z.string(),
  }),
  sources: z.array(
    z.object({ type: z.string(), id: z.string(), label: z.string() }),
  ),
  sourceCount: z.number().int().nonnegative(),
  lastSynced: z.string().nullable(),
  caveats: z
    .array(z.object({ code: z.string(), text: z.string() }))
    .default([]),
});

const period = z.object({ start: z.iso.date(), end: z.iso.date() });

export const revenueView = z.object({
  period,
  total: z.number(),
  invoiceCount: z.number().int(),
  comparison: z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    total: z.number(),
    deltaPercent: z.number().nullable(),
  }),
  series: z.array(z.object({ month: z.string(), total: z.number() })),
  meta,
});

export const clientsView = z.object({
  period,
  total: z.number(),
  clients: z.array(
    z.object({
      contactId: z.string(),
      name: z.string(),
      total: z.number(),
      share: z.number().nullable(),
    }),
  ),
  otherTotal: z.number(),
  top1Share: z.number().nullable(),
  top3Share: z.number().nullable(),
  meta,
});

export const unpaidView = z.object({
  totals: z.object({
    outstanding: z.number(),
    overdue: z.number(),
    count: z.number().int(),
    overdueCount: z.number().int(),
  }),
  ageing: z.array(
    z.object({ bucket: z.string(), total: z.number(), count: z.number() }),
  ),
  invoices: z.array(
    z.object({
      id: z.string(),
      number: z.string().nullable(),
      client: z.string(),
      dueDate: z.iso.date().nullable(),
      daysOverdue: z.number().int(),
      balance: z.number(),
    }),
  ),
  page: z.object({ total: z.number().int() }),
  meta,
});

export const expenseView = z.object({
  period,
  total: z.number(),
  expenseCount: z.number().int(),
  comparison: z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    total: z.number(),
    deltaPercent: z.number().nullable(),
  }),
  categories: z.array(
    z.object({ categoryId: z.string(), name: z.string(), total: z.number() }),
  ),
  uncategorised: z.object({ total: z.number() }),
  otherTotal: z.number(),
  meta,
});

export type CardMeta = z.output<typeof meta>;

export { meta as metaView };
