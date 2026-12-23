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
      /** Credit from earlier periods is not subtracted from the amount. */
      carryForward: boolean;
      lastSynced: string | null;
      timeZone: string;
    }
  | {
      id: "tax";
      state: "ok";
      currency: string;
      /** Tax on the year's profit so far plus 12 months of pension (EFKA), as the tool computes it. */
      setAside: number;
      /** Year of the rules in use when they are older than the tax year; otherwise null. */
      fallbackYear: number | null;
      /** No start year is set, so the estimate assumes the full advance. */
      startYearMissing: boolean;
      lastSynced: string | null;
      timeZone: string;
    }
  /** The user has to fill in a setting first; `href` is where. */
  | {
      id: "vat" | "tax";
      state: "needs_setup";
      reason: "not_vat_registered" | "tax_profile_missing" | "country_missing";
      href: string;
    }
  /** The tool has no rules for this country, business type or currency yet. */
  | {
      id: "vat" | "tax";
      state: "unavailable";
      reason: "unsupported" | "entity" | "no_rules" | "currency";
    }
  | { id: PinnedWidgetId; state: "error" };

export type PinnedWidgetId = "revenue" | "unpaid" | "vat" | "tax";

export const SETTINGS_HREF = "/settings/organisation";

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

const vatOutput = z.object({
  status: z.enum(["ok", "not_vat_registered", "unsupported_country"]),
  period: z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    complete: z.boolean(),
  }),
  figures: z
    .object({
      netPayable: z.number(),
      direction: z.enum(["payable", "credit", "zero"]),
    })
    .nullable(),
  meta: meta.extend({ caveats: z.array(z.object({ code: z.string() })) }),
});

/** VAT widget from a `get_vat_position` result. */
export function buildVatWidget(output: unknown): PinnedWidget {
  const parsed = vatOutput.safeParse(output);
  if (!parsed.success) return { id: "vat", state: "error" };
  const { status, period, figures, meta: m } = parsed.data;
  if (status === "not_vat_registered") {
    return {
      id: "vat",
      state: "needs_setup",
      reason: "not_vat_registered",
      href: SETTINGS_HREF,
    };
  }
  if (status === "unsupported_country") {
    return { id: "vat", state: "unavailable", reason: "unsupported" };
  }
  if (!figures) return { id: "vat", state: "error" };
  return {
    id: "vat",
    state: "ok",
    currency: m.currency,
    netPayable: figures.netPayable,
    direction: figures.direction,
    periodStart: period.start,
    periodEnd: period.end,
    periodComplete: period.complete,
    carryForward: m.caveats.some(
      (c) => c.code === "carry_forward_not_modelled",
    ),
    lastSynced: m.lastSynced,
    timeZone: m.timeZone,
  };
}

const taxOutput = z.object({
  status: z.enum([
    "ok",
    "needs_settings",
    "entity_not_supported",
    "rules_not_available",
    "currency_not_supported",
    "unsupported_country",
  ]),
  scenarios: z
    .object({ yearToDate: z.object({ setAsideNow: z.number() }) })
    .nullable(),
  rules: z.object({ year: z.number().nullable(), fallback: z.boolean() }),
  meta: meta.extend({ caveats: z.array(z.object({ code: z.string() })) }),
});

const UNAVAILABLE_REASON = {
  unsupported_country: "unsupported",
  entity_not_supported: "entity",
  rules_not_available: "no_rules",
  currency_not_supported: "currency",
} as const;

/** Tax set-aside widget from a `get_tax_set_aside` result; always an estimate. */
export function buildTaxWidget(output: unknown): PinnedWidget {
  const parsed = taxOutput.safeParse(output);
  if (!parsed.success) return { id: "tax", state: "error" };
  const { status, scenarios, rules, meta: m } = parsed.data;
  if (status === "needs_settings") {
    return {
      id: "tax",
      state: "needs_setup",
      reason: "tax_profile_missing",
      href: SETTINGS_HREF,
    };
  }
  if (status !== "ok") {
    return {
      id: "tax",
      state: "unavailable",
      reason: UNAVAILABLE_REASON[status],
    };
  }
  if (!scenarios) return { id: "tax", state: "error" };
  return {
    id: "tax",
    state: "ok",
    currency: m.currency,
    setAside: scenarios.yearToDate.setAsideNow,
    fallbackYear: rules.fallback ? rules.year : null,
    startYearMissing: m.caveats.some(
      (c) => c.code === "tax_start_year_not_set",
    ),
    lastSynced: m.lastSynced,
    timeZone: m.timeZone,
  };
}
