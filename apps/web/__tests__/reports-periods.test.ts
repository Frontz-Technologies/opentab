import { describe, it, expect } from "vitest";
import { periodToDateRange, comparisonRange } from "@/lib/reports/periods";
import type { PeriodKey } from "@/lib/reports/types";

const iso = (r: { start: Date; end: Date } | null) =>
  r && [r.start.toISOString().slice(0, 10), r.end.toISOString().slice(0, 10)];

describe("periodToDateRange", () => {
  const cases: [PeriodKey, string, [string, string]][] = [
    ["month", "2026-12-06", ["2026-12-01", "2026-12-31"]],
    ["month", "2026-12-01", ["2026-12-01", "2026-12-31"]],
    ["month", "2026-11-30", ["2026-11-01", "2026-11-30"]],
    ["quarter", "2026-12-06", ["2026-10-01", "2026-12-31"]],
    ["quarter", "2026-01-01", ["2026-01-01", "2026-03-31"]],
    ["year", "2026-12-06", ["2026-01-01", "2026-12-31"]],
    ["30days", "2026-12-06", ["2026-11-06", "2026-12-06"]],
    ["all", "2026-12-06", ["2000-01-01", "2026-12-06"]],
  ];

  it.each(cases)("%s on %s", (period, today, expected) => {
    expect(iso(periodToDateRange(period, today))).toEqual(expected);
  });

  it("starts at UTC midnight", () => {
    const r = periodToDateRange("month", "2026-12-06");
    expect(r.start.getUTCHours()).toBe(0);
  });
});

describe("comparisonRange", () => {
  const cases: [PeriodKey, string, [string, string]][] = [
    ["month", "2026-01-15", ["2025-01-01", "2025-01-31"]],
    ["quarter", "2026-01-15", ["2025-01-01", "2025-03-31"]],
    ["year", "2026-12-06", ["2025-01-01", "2025-12-31"]],
    ["30days", "2026-12-06", ["2025-11-06", "2025-12-06"]],
    ["month", "2028-02-10", ["2027-02-01", "2027-02-28"]],
  ];

  it.each(cases)(
    "%s on %s is the same dates a year earlier",
    (period, today, expected) => {
      expect(iso(comparisonRange(periodToDateRange(period, today)))).toEqual(
        expected,
      );
    },
  );

  it("moves 29 February to 28 February", () => {
    const leap = { start: new Date("2028-02-29"), end: new Date("2028-03-31") };
    expect(iso(comparisonRange(leap))).toEqual(["2027-02-28", "2027-03-31"]);
  });
});
