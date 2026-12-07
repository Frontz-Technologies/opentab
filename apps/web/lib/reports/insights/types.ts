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
  revenueByClient: RevenueByCientRow[];
  countryCode: string | null;
  /** The organisation's currency, for the amounts the insights name. */
  currency: string;
  /** Not registered for VAT: no VAT reminders. */
  vatRegistered: boolean;
  period: PeriodKey;
  /** The user's calendar date (YYYY-MM-DD). */
  today: string;
  /** The period has not ended: its figures so far are not a full period. */
  periodUnfinished: boolean;
}
