import { describe, it, expect } from "vitest";
import { periodToDateRange, previousPeriodRange } from "@/lib/reports/periods";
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

describe("previousPeriodRange", () => {
  const cases: [PeriodKey, string, [string, string] | null][] = [
    ["month", "2026-01-15", ["2025-12-01", "2025-12-31"]],
    ["quarter", "2026-01-15", ["2025-10-01", "2025-12-31"]],
    ["year", "2026-12-06", ["2025-01-01", "2025-12-31"]],
    ["30days", "2026-12-06", ["2026-10-07", "2026-11-05"]],
    ["all", "2026-12-06", null],
  ];

  it.each(cases)("%s on %s", (period, today, expected) => {
    expect(iso(previousPeriodRange(period, today))).toEqual(expected);
  });
});
