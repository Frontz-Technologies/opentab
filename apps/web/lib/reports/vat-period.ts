export type VatPeriod = "monthly" | "quarterly";

export type VatPeriodRange = {
  /** First day, `YYYY-MM-DD`. */
  start: string;
  /** Last day, `YYYY-MM-DD`. */
  end: string;
  period: VatPeriod;
  /** True when the organisation has not set a period and monthly is assumed. */
  assumed: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The VAT filing period that contains `today` (or the one before it), from
 * the organisation's setting. No setting means monthly, flagged as assumed;
 * a quarterly setting gives calendar quarters. Pure date arithmetic on ISO strings, so the server's
 * time zone cannot move a boundary.
 */
export function vatPeriodRange(
  setting: VatPeriod | null | undefined,
  today: string,
  which: "current" | "previous" = "current",
): VatPeriodRange {
  const period: VatPeriod = setting ?? "monthly";
  const length = period === "monthly" ? 1 : 3;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;

  // Month index counted from year 0, moved back one period when asked.
  const first =
    year * 12 +
    Math.floor(month / length) * length -
    (which === "previous" ? length : 0);
  const startYear = Math.floor(first / 12);
  const startMonth = first % 12;
  const last = first + length - 1;
  const endYear = Math.floor(last / 12);
  const endMonth = last % 12;
  const endDay = new Date(Date.UTC(endYear, endMonth + 1, 0)).getUTCDate();

  return {
    start: `${String(startYear).padStart(4, "0")}-${pad(startMonth + 1)}-01`,
    end: `${String(endYear).padStart(4, "0")}-${pad(endMonth + 1)}-${pad(endDay)}`,
    period,
    assumed: setting == null,
  };
}
