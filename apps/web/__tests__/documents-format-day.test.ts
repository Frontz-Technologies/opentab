import { describe, expect, it } from "vitest";
import { createFormatter } from "use-intl";

import { formatDay } from "@/app/(app)/documents/format-day";

const fakeFormat = {
  dateTime: (d: Date, o: Intl.DateTimeFormatOptions) =>
    JSON.stringify([d.toISOString(), o]),
};

describe("formatDay", () => {
  it("formats a valid iso day with the injected formatter", () => {
    expect(formatDay("2026-03-10", fakeFormat)).toBe(
      '["2026-03-10T00:00:00.000Z",{"dateStyle":"medium","timeZone":"UTC"}]',
    );
  });

  it("returns null for null", () => {
    expect(formatDay(null, fakeFormat)).toBeNull();
  });

  it("returns non-matching strings as is", () => {
    expect(formatDay("2026-13-40", fakeFormat)).toBe("2026-13-40");
    expect(formatDay("10/03/2026", fakeFormat)).toBe("10/03/2026");
  });

  it("returns impossible calendar days as is", () => {
    expect(formatDay("2026-02-30", fakeFormat)).toBe("2026-02-30");
  });

  it.each(["en", "el", "es"])(
    "formats with the real formatter for %s",
    (locale) => {
      const format = createFormatter({ locale, timeZone: "UTC" });
      const result = formatDay("2026-03-10", format);
      expect(result).toBe(
        new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeZone: "UTC",
        }).format(new Date("2026-03-10T00:00:00Z")),
      );
      expect(result).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    },
  );
});
