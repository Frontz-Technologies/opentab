import { describe, it, expect } from "vitest";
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

describe("defaultPeriod", () => {
  it("is last month", () => {
    expect(defaultPeriod(new Date("2026-03-15T10:00:00Z"))).toBe("2026-02");
  });

  it("gives December of the previous year in January", () => {
    expect(defaultPeriod(new Date("2026-01-02T00:00:00Z"))).toBe("2025-12");
  });
});

describe("isFuturePeriod", () => {
  const now = new Date("2026-03-15T10:00:00Z");

  it("is true only after the current month", () => {
    expect(isFuturePeriod("2026-04", now)).toBe(true);
    expect(isFuturePeriod("2027-01", now)).toBe(true);
    expect(isFuturePeriod("2026-03", now)).toBe(false);
    expect(isFuturePeriod("2025-12", now)).toBe(false);
  });
});
