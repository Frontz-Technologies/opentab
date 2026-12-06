import { describe, it, expect } from "vitest";
import {
  resolvePeriod,
  todayInZone,
  monthsBetween,
} from "@/lib/tool-catalogue";

const range = (
  period: Parameters<typeof resolvePeriod>[0]["period"],
  today: string,
) => {
  const r = resolvePeriod({ period }, today);
  return [r.start, r.end];
};

describe("resolvePeriod presets", () => {
  it.each([
    ["this_month", "2026-01-01", ["2026-01-01", "2026-01-31"]],
    ["last_month", "2026-01-01", ["2025-12-01", "2025-12-31"]],
    ["this_quarter", "2026-01-01", ["2026-01-01", "2026-03-31"]],
    ["last_quarter", "2026-01-01", ["2025-10-01", "2025-12-31"]],
    ["ytd", "2026-01-01", ["2026-01-01", "2026-01-01"]],
    ["this_year", "2026-01-01", ["2026-01-01", "2026-12-31"]],
    ["last_year", "2026-01-01", ["2025-01-01", "2025-12-31"]],
    ["this_month", "2026-03-31", ["2026-03-01", "2026-03-31"]],
    ["last_month", "2026-03-31", ["2026-02-01", "2026-02-28"]],
    ["this_quarter", "2026-03-31", ["2026-01-01", "2026-03-31"]],
    ["last_quarter", "2026-03-31", ["2025-10-01", "2025-12-31"]],
    ["this_quarter", "2026-12-31", ["2026-10-01", "2026-12-31"]],
    ["last_quarter", "2026-12-31", ["2026-07-01", "2026-09-30"]],
    ["last_month", "2026-12-31", ["2026-11-01", "2026-11-30"]],
    ["this_month", "2028-02-29", ["2028-02-01", "2028-02-29"]],
    ["last_month", "2028-03-01", ["2028-02-01", "2028-02-29"]],
    ["last_year", "2028-02-29", ["2027-01-01", "2027-12-31"]],
    ["this_quarter", "2026-07-15", ["2026-07-01", "2026-09-30"]],
    ["last_quarter", "2026-07-15", ["2026-04-01", "2026-06-30"]],
    ["ytd", "2026-07-15", ["2026-01-01", "2026-07-15"]],
  ] as const)("%s on %s", (preset, today, expected) => {
    expect(range(preset, today)).toEqual(expected);
  });

  it("defaults to this month", () => {
    expect(resolvePeriod({}, "2026-07-15").preset).toBe("this_month");
  });
});

describe("comparison window", () => {
  it("is the same dates one year earlier", () => {
    expect(
      resolvePeriod({ period: "this_month" }, "2026-07-15").compare,
    ).toEqual({
      start: "2025-07-01",
      end: "2025-07-31",
    });
  });

  it("clamps 29 February to 28 February", () => {
    const r = resolvePeriod({ period: "this_month" }, "2028-02-10");
    expect(r.end).toBe("2028-02-29");
    expect(r.compare).toEqual({ start: "2027-02-01", end: "2027-02-28" });
  });

  it("compares year to date over the same elapsed days", () => {
    expect(resolvePeriod({ period: "ytd" }, "2026-07-15").compare).toEqual({
      start: "2025-01-01",
      end: "2025-07-15",
    });
  });
});

describe("custom ranges", () => {
  const custom = (from?: string, to?: string) =>
    resolvePeriod({ period: "custom", from, to }, "2026-07-15");

  it("accepts a valid range", () => {
    expect(custom("2026-02-01", "2026-02-28")).toMatchObject({
      start: "2026-02-01",
      end: "2026-02-28",
    });
  });

  it.each([
    ["from after to", "2026-05-01", "2026-04-01"],
    ["missing to", "2026-05-01", undefined],
    ["missing from", undefined, "2026-05-01"],
    ["over 5 years", "2020-01-01", "2026-01-02"],
    ["not a calendar date", "2026-02-30", "2026-03-01"],
    ["wrong format", "01/02/2026", "2026-03-01"],
  ])("rejects %s", (_name, from, to) => {
    expect(() => custom(from, to)).toThrow(/^invalid_period/);
  });

  it("accepts exactly 5 years", () => {
    expect(() => custom("2021-01-01", "2026-01-01")).not.toThrow();
  });
});

describe("todayInZone", () => {
  const instant = new Date("2026-11-30T23:30:00Z");

  it("uses the user's calendar day", () => {
    expect(todayInZone(instant, "Europe/Athens")).toBe("2026-12-01");
    expect(todayInZone(instant, "UTC")).toBe("2026-11-30");
  });

  it("falls back to UTC for an unknown zone", () => {
    expect(todayInZone(instant, "Not/AZone")).toBe("2026-11-30");
  });
});

describe("monthsBetween", () => {
  it("crosses a year boundary", () => {
    expect(monthsBetween("2025-11-15", "2026-02-01")).toEqual([
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
  });

  it("returns one month for a one-month range", () => {
    expect(monthsBetween("2026-04-01", "2026-04-30")).toEqual(["2026-04"]);
  });
});
