import { describe, it, expect } from "vitest";
import { todayInZone } from "@/lib/tool-catalogue";
import {
  defaultPeriod,
  isFuturePeriod,
  isValidPeriod,
  monthRange,
  periodSchema,
} from "@/lib/accountant-package/period";

describe("isValidPeriod / periodSchema", () => {
  it.each(["2026-03", "2000-01", "2100-12"])("accepts %s", (p) => {
    expect(isValidPeriod(p)).toBe(true);
    expect(periodSchema.safeParse(p).success).toBe(true);
  });

  it.each(["2026-13", "2026-00", "2026-3", "1999-12", "2101-01", "x", ""])(
    "rejects %s",
    (p) => {
      expect(isValidPeriod(p)).toBe(false);
      expect(periodSchema.safeParse(p).success).toBe(false);
    },
  );

  it("rejects non-strings", () => {
    expect(isValidPeriod(202603)).toBe(false);
    expect(isValidPeriod(null)).toBe(false);
  });
});

describe("monthRange", () => {
  it("gives the first and last day", () => {
    expect(monthRange("2026-03")).toEqual({
      from: "2026-03-01",
      to: "2026-03-31",
      nextMonthStart: "2026-04-01",
    });
  });

  it("handles leap February", () => {
    expect(monthRange("2028-02").to).toBe("2028-02-29");
    expect(monthRange("2026-02").to).toBe("2026-02-28");
  });

  it("rolls December into the next year", () => {
    expect(monthRange("2026-12").nextMonthStart).toBe("2027-01-01");
  });

  it("throws for an invalid period", () => {
    expect(() => monthRange("2026-13")).toThrow("Invalid period");
  });
});

// The page and the action pass the user's calendar date, not the UTC one.
// 2026-06-30T21:30Z is 1 July in Athens, 30 June in UTC and in Los Angeles.
const INSTANT = new Date("2026-06-30T21:30:00Z");
const zones = [
  ["Europe/Athens", "2026-06"],
  ["UTC", "2026-05"],
  ["America/Los_Angeles", "2026-05"],
] as const;

describe("defaultPeriod", () => {
  it("is last month", () => {
    expect(defaultPeriod("2026-03-15")).toBe("2026-02");
  });

  it("gives December of the previous year in January", () => {
    expect(defaultPeriod("2026-01-02")).toBe("2025-12");
  });

  it.each(zones)("follows the time zone %s", (zone, expected) => {
    expect(defaultPeriod(todayInZone(INSTANT, zone))).toBe(expected);
  });
});

describe("isFuturePeriod", () => {
  const today = "2026-03-15";

  it("is true only after the current month", () => {
    expect(isFuturePeriod("2026-04", today)).toBe(true);
    expect(isFuturePeriod("2027-01", today)).toBe(true);
    expect(isFuturePeriod("2026-03", today)).toBe(false);
    expect(isFuturePeriod("2025-12", today)).toBe(false);
  });

  it("opens July only where it is already July", () => {
    const future = (zone: string) =>
      isFuturePeriod("2026-07", todayInZone(INSTANT, zone));
    expect(future("Europe/Athens")).toBe(false);
    expect(future("UTC")).toBe(true);
    expect(future("America/Los_Angeles")).toBe(true);
  });
});
