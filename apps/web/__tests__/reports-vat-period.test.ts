import { describe, it, expect } from "vitest";
import { vatPeriodRange } from "@/lib/reports/vat-period";

const q = (start: string, end: string) => ({
  start,
  end,
  period: "quarterly",
  assumed: false,
});
const m = (start: string, end: string, assumed = false) => ({
  start,
  end,
  period: "monthly",
  assumed,
});

describe("vatPeriodRange", () => {
  it.each([
    ["2026-01-01", "current", q("2026-01-01", "2026-03-31")],
    ["2026-03-31", "current", q("2026-01-01", "2026-03-31")],
    ["2026-12-31", "current", q("2026-10-01", "2026-12-31")],
    ["2026-01-15", "previous", q("2025-10-01", "2025-12-31")],
    ["2026-04-02", "previous", q("2026-01-01", "2026-03-31")],
  ] as const)("quarterly: %s %s", (today, which, expected) => {
    expect(vatPeriodRange("quarterly", today, which)).toEqual(expected);
  });

  it.each([
    ["2026-01-01", "current", m("2026-01-01", "2026-01-31")],
    ["2024-02-10", "current", m("2024-02-01", "2024-02-29")],
    ["2026-01-20", "previous", m("2025-12-01", "2025-12-31")],
    ["2026-03-05", "previous", m("2026-02-01", "2026-02-28")],
  ] as const)("monthly: %s %s", (today, which, expected) => {
    expect(vatPeriodRange("monthly", today, which)).toEqual(expected);
  });

  it.each([null, undefined])(
    "assumes monthly and says so when the setting is %s",
    (setting) => {
      expect(vatPeriodRange(setting, "2026-05-10")).toEqual(
        m("2026-05-01", "2026-05-31", true),
      );
      expect(vatPeriodRange(setting, "2026-01-10", "previous")).toEqual(
        m("2025-12-01", "2025-12-31", true),
      );
    },
  );
});
