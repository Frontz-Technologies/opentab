import type {
  CountryProvider,
  TaxProjectionInput,
  TaxProjectionResult,
  TaxTableMissing,
} from "@opentab/country-kit";
import { roundMoney, utcDate } from "./shared";

/** The full-year scenario starts on this day of the year (1 January is day 1). */
const MIN_DAY_FOR_ANNUALISING = 60;

const DAY_MS = 86_400_000;

/** Day number of `isoDate` in its year (1 January is 1) and the year's length. */
export function dayOfYear(isoDate: string): {
  day: number;
  daysInYear: number;
} {
  const year = Number(isoDate.slice(0, 4));
  const day =
    Math.round((utcDate(isoDate).getTime() - Date.UTC(year, 0, 1)) / DAY_MS) +
    1;
  const daysInYear = Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1);
  return { day, daysInYear: Math.round(daysInYear / DAY_MS) };
}

/** Straight line from `day` days to the whole year; multiplies before dividing. */
export function annualise(
  amount: number,
  day: number,
  daysInYear: number,
): number {
  return roundMoney((amount * daysInYear) / day);
}

export type SetAsideStatus =
  | "ok"
  | "unsupported_country"
  | "rules_not_available"
  | "currency_not_supported"
  | "entity_not_supported"
  | "needs_settings";

/** The calculator's entity type for a supported settings type. */
export function calculatorEntity(
  entityType?: string,
): "freelancer" | "oe" | "ee" {
  return entityType === "oe" || entityType === "ee" ? entityType : "freelancer";
}

/** First reason, in this order, why no tax amount can be given. */
export function setAsideStatus(i: {
  supportsTaxProjection: boolean;
  rulesYear: number | null;
  taxYear: number;
  currency: string;
  entityType?: string;
  efkaCategory?: number;
}): { status: SetAsideStatus; missingSettings: string[] } {
  const missingSettings = [
    ...(i.entityType ? [] : ["entityType"]),
    ...(i.efkaCategory ? [] : ["efkaCategory"]),
  ];
  const status = ((): SetAsideStatus => {
    if (!i.supportsTaxProjection) return "unsupported_country";
    // Newer rules than this year, or none: nothing to fall back on.
    if (i.rulesYear === null || i.rulesYear > i.taxYear) {
      return "rules_not_available";
    }
    if (i.currency !== "EUR") return "currency_not_supported";
    if (i.entityType && !["freelancer", "oe", "ee"].includes(i.entityType)) {
      return "entity_not_supported";
    }
    return missingSettings.length > 0 ? "needs_settings" : "ok";
  })();
  return {
    status,
    missingSettings: status === "needs_settings" ? missingSettings : [],
  };
}

/**
 * Calculator figures for one basis plus what to set aside now: income tax,
 * next year's advance and EFKA. EFKA is monthly: count `months` (months begun
 * YTD, 12 for a full year).
 */
export function toScenario(
  result: TaxProjectionResult,
  revenue: number,
  expenses: number,
  months: number,
) {
  const incomeTaxForYear = roundMoney(result.incomeTax);
  const efkaMonthly = roundMoney(result.efkaAnnual / 12);
  const efkaForYear = roundMoney(efkaMonthly * months);
  const advanceDueNextYear = roundMoney(result.taxPrepayment);
  return {
    revenue,
    expenses,
    taxableIncome: roundMoney(result.taxableIncome),
    incomeTaxForYear,
    brackets: result.bracketBreakdown.map((b) => ({
      from: b.from,
      to: b.to,
      rate: b.rate,
      tax: roundMoney(b.taxAmount),
    })),
    efkaForYear,
    efkaMonths: months,
    efkaMonthly,
    advanceDueNextYear,
    setAsideNow: roundMoney(
      incomeTaxForYear + advanceDueNextYear + efkaForYear,
    ),
  };
}

type Calculate = (
  input: TaxProjectionInput,
) => TaxProjectionResult | TaxTableMissing;

/** A year with no tax table gives no figure, whatever the settings are. */
export function withTableCheck(
  status: SetAsideStatus,
  provider: Pick<CountryProvider, "missingTaxTable">,
  taxYear: number,
) {
  const missingTable =
    status === "ok" ? (provider.missingTaxTable?.(taxYear) ?? null) : null;
  return {
    status: missingTable ? ("rules_not_available" as const) : status,
    missingTable,
  };
}

/** One scenario and whether the advance was halved, or the typed `tax_table_missing` result. */
function scenarioFor(
  calculate: Calculate,
  rules: Omit<TaxProjectionInput, "annualRevenue" | "deductibleExpenses">,
  revenue: number,
  expenses: number,
  months: number,
) {
  const result = calculate({
    ...rules,
    annualRevenue: revenue,
    deductibleExpenses: expenses,
  });
  if ("error" in result) return result;
  return {
    scenario: toScenario(result, revenue, expenses, months),
    advanceReduced: result.advanceReduced,
  };
}

type BuiltScenarios =
  | { missing: { table: string; year: number } }
  | {
      missing?: undefined;
      /** The calculator halved the advance (the same in both scenarios). */
      advanceReduced: boolean;
      yearToDate: ReturnType<typeof toScenario>;
      annualised: ReturnType<typeof toScenario> | null;
      annualisedUnavailable: "too_early_in_year" | null;
    };

/**
 * Year-to-date and annualised scenarios, or the calculator's typed
 * `tax_table_missing` result as `{ missing }`: then no figures are given.
 */
export function buildScenarios(
  calculate: Calculate,
  rules: Omit<TaxProjectionInput, "annualRevenue" | "deductibleExpenses">,
  totals: { revenue: number; expenses: number },
  today: string,
): BuiltScenarios {
  const { revenue, expenses } = totals;
  const { day, daysInYear } = dayOfYear(today);
  const early = day < MIN_DAY_FOR_ANNUALISING;
  const yearToDate = scenarioFor(
    calculate,
    rules,
    revenue,
    expenses,
    Number(today.slice(5, 7)),
  );
  const annualised = early
    ? null
    : scenarioFor(
        calculate,
        rules,
        annualise(revenue, day, daysInYear),
        annualise(expenses, day, daysInYear),
        12,
      );
  for (const s of [yearToDate, annualised]) {
    if (s && "error" in s) return { missing: { table: s.table, year: s.year } };
  }
  // Both scenarios are the same tax year, so they agree on the reduction.
  const ok = yearToDate as Exclude<typeof yearToDate, TaxTableMissing>;
  return {
    advanceReduced: ok.advanceReduced,
    yearToDate: ok.scenario,
    annualised: (annualised as typeof ok | null)?.scenario ?? null,
    annualisedUnavailable: early ? ("too_early_in_year" as const) : null,
  };
}
