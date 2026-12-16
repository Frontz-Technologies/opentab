import type {
  ExpenseByCategoryRow,
  RevenueByCientRow,
  PeriodKey,
} from "../types";

export interface InsightCard {
  id: string;
  type: "info" | "risk" | "success";
  // String identifier (lucide-react export name) — kept as a string because
  // these cards are produced server-side and serialized into the RSC payload
  // for the dashboard Client Component. Component references cannot cross
  // that boundary; clients resolve the icon via `<IconByName name=... />`.
  icon: string;
  // Keys under the `dashboard.insights` messages. The card translates them,
  // so each language reads its own text.
  titleKey: string;
  descriptionKey: string;
  /** Values the texts use, for example `{count}` or `{category}`. */
  values?: Record<string, string | number>;
  /** Amounts the card formats in the user's number format. */
  money?: Record<string, { amount: number; currency: string }>;
  /** Percentages the card formats in the user's number format. */
  percent?: Record<string, number>;
  action?: { labelKey: string; href: string };
}

/**
 * The VAT position of the current and the previous VAT period, as the
 * `get_vat_position` tool reports it. `net` is output minus input VAT:
 * negative is a credit.
 */
/** One VAT period of the card; the texts pick the part they need. */
export interface VatCardPeriod {
  /** Output minus input VAT: negative is a credit. */
  net: number;
  year: number;
  /** 1 to 4: the calendar quarter holding the period's first day. */
  quarter: number;
  /** Month name in the user's language as read inside a sentence. */
  month: string;
  /** Month name as read at the start of a sentence (capitalised). */
  monthHead: string;
}

/**
 * The VAT position of the current and the previous VAT period, as the
 * `get_vat_position` tool reports it. The texts name a month or a quarter
 * according to `kind`.
 */
export interface VatCardData {
  kind: "monthly" | "quarterly";
  currency: string;
  current: VatCardPeriod;
  previous: VatCardPeriod;
  /** Days left in the current period; 0 on its last day. */
  daysLeft: number;
}

export interface InsightContext {
  revenue: { total: number; previousTotal: number | null };
  expenses: {
    total: number;
    previousTotal: number | null;
    byCategory: ExpenseByCategoryRow[];
  };
  outstanding: {
    total: number;
    overdueTotal: number;
    overdueCount: number;
  };
  /** Every client of the period, largest first (not only the ones the chart shows). */
  revenueByClient: RevenueByCientRow[];
  countryCode: string | null;
  /** The organisation's currency, for the amounts the insights name. */
  currency: string;
  /** Not registered for VAT: no VAT reminders. */
  vatRegistered: boolean;
  /** Null when there is nothing to show or the VAT position could not be read. */
  vat: VatCardData | null;
  period: PeriodKey;
  /** The user's calendar date (YYYY-MM-DD). */
  today: string;
  /** The period has not ended: its figures so far are not a full period. */
  periodUnfinished: boolean;
}
