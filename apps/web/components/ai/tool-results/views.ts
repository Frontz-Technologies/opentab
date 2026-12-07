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

export type CardMeta = z.output<typeof meta>;
