import { describe, expect, it } from "vitest";
import {
  formatFileSize,
  formatUserDate,
  formatUserDateTime,
  toUserDateFormat,
} from "@/lib/user-format";

// 2026-03-31 22:30 UTC is already 1 April, 01:30 in Athens (UTC+3 in summer time).
const at = new Date("2026-03-31T22:30:00Z");

describe("user date format", () => {
  it.each([
    ["DD/MM/YYYY", "01/04/2026 01:30"],
    ["MM/DD/YYYY", "04/01/2026 01:30"],
    ["YYYY-MM-DD", "2026-04-01 01:30"],
  ] as const)("writes %s in the user's time zone", (dateFormat, expected) => {
    expect(
      formatUserDateTime(at, { dateFormat, timeZone: "Europe/Athens" }),
    ).toBe(expected);
  });

  it("keeps the UTC day for a UTC user and drops the time for a date", () => {
    const prefs = { dateFormat: "DD/MM/YYYY", timeZone: "UTC" } as const;
    expect(formatUserDateTime(at, prefs)).toBe("31/03/2026 22:30");
    expect(formatUserDate(at, prefs)).toBe("31/03/2026");
  });

  it("falls back to UTC for an unknown time zone", () => {
    expect(
      formatUserDate(at, {
        dateFormat: "YYYY-MM-DD",
        timeZone: "Nowhere/Land",
      }),
    ).toBe("2026-03-31");
  });

  it("falls back to the default for an unknown stored format", () => {
    expect(toUserDateFormat("DD.MM.YY")).toBe("DD/MM/YYYY");
    expect(toUserDateFormat(null)).toBe("DD/MM/YYYY");
    expect(toUserDateFormat("YYYY-MM-DD")).toBe("YYYY-MM-DD");
  });
});

describe("file size", () => {
  it("uses the user's decimal separator", () => {
    expect(formatFileSize(1_258_291, "us")).toBe("1.2 MB");
    expect(formatFileSize(1_258_291, "eu")).toBe("1,2 MB");
    expect(formatFileSize(1_258_291, "fr")).toBe("1,2 MB");
  });

  it("covers bytes and kilobytes", () => {
    expect(formatFileSize(512, "eu")).toBe("512 B");
    expect(formatFileSize(2048, "us")).toBe("2.0 KB");
  });
});
