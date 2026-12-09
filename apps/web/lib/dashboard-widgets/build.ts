import { z } from "zod";

/** What a widget card shows. Plain data: the card formats it. */
export type PinnedWidget =
  | {
      id: "revenue";
      state: "ok";
      currency: string;
      total: number;
      comparison: {
        start: string;
        end: string;
        total: number;
        /** Null when the earlier dates had no revenue. */
        deltaPercent: number | null;
      };
      lastSynced: string | null;
      timeZone: string;
    }
  | {
      id: "unpaid";
      state: "ok";
      currency: string;
      outstanding: number;
      overdue: number;
      overdueCount: number;
      lastSynced: string | null;
      timeZone: string;
    }
  | {
      id: "vat";
      state: "ok";
      currency: string;
      netPayable: number;
      direction: "payable" | "credit" | "zero";
      periodStart: string;
      periodEnd: string;
      /** False until the last day of the VAT period has passed. */
      periodComplete: boolean;
      lastSynced: string | null;
      timeZone: string;
    }
  | {
      id: "tax";
      state: "ok";
      currency: string;
      /** Tax and pension to put aside from the year's profit so far. */
      setAside: number;
      lastSynced: string | null;
      timeZone: string;
    }
  /** The user has to fill in a setting first; `href` is where. */
  | {
      id: "vat" | "tax";
      state: "needs_setup";
      reason: "not_vat_registered" | "tax_profile_missing";
      href: string;
    }
  /** The tool has no rules for this country, business type or currency yet. */
  | { id: "vat" | "tax"; state: "unavailable" }
  | { id: PinnedWidgetId; state: "error" };

export type PinnedWidgetId = "revenue" | "unpaid" | "vat" | "tax";

const SETTINGS_HREF = "/settings/organisation";

const meta = z.object({
  currency: z.string().length(3),
  timeZone: z.string(),
  lastSynced: z.string().nullable(),
});

const revenueOutput = z.object({
  total: z.number(),
  comparison: z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    total: z.number(),
    deltaPercent: z.number().nullable(),
  }),
  meta,
});

const unpaidOutput = z.object({
  totals: z.object({
    outstanding: z.number(),
    overdue: z.number(),
    overdueCount: z.number().int(),
  }),
  meta,
});

/** Revenue widget from a `get_revenue_summary` result; bad shape is an error card. */
export function buildRevenueWidget(output: unknown): PinnedWidget {
  const parsed = revenueOutput.safeParse(output);
  if (!parsed.success) return { id: "revenue", state: "error" };
  const { total, comparison, meta: m } = parsed.data;
  return {
    id: "revenue",
    state: "ok",
    currency: m.currency,
    total,
    comparison,
    lastSynced: m.lastSynced,
    timeZone: m.timeZone,
  };
}

/** Unpaid widget from a `list_unpaid_invoices` result. */
export function buildUnpaidWidget(output: unknown): PinnedWidget {
  const parsed = unpaidOutput.safeParse(output);
  if (!parsed.success) return { id: "unpaid", state: "error" };
  const { totals, meta: m } = parsed.data;
  return {
    id: "unpaid",
    state: "ok",
    currency: m.currency,
    outstanding: totals.outstanding,
    overdue: totals.overdue,
    overdueCount: totals.overdueCount,
    lastSynced: m.lastSynced,
    timeZone: m.timeZone,
  };
}
