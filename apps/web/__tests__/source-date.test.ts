import { describe, it, expect } from "vitest";
import { effectiveSourceDate } from "@/lib/documents/source-date";

const fetchedAt = new Date("2020-01-15T10:00:00Z");
const mail = (date: unknown) => ({
  issueDate: null,
  rawPayloadJson: { mail: { date } },
  fetchedAt,
});

describe("effectiveSourceDate", () => {
  it("keeps a real mail date, leap day included", () => {
    expect(effectiveSourceDate(mail("2026-03-10"))).toBe("2026-03-10");
    expect(effectiveSourceDate(mail("2028-02-29"))).toBe("2028-02-29");
  });

  it("falls back to the fetch day for a date that does not exist", () => {
    expect(effectiveSourceDate(mail("2026-02-31"))).toBe("2020-01-15");
    expect(effectiveSourceDate(mail("2027-02-29"))).toBe("2020-01-15");
    expect(effectiveSourceDate(mail("0000-01-01"))).toBe("2020-01-15");
    expect(effectiveSourceDate(mail(42))).toBe("2020-01-15");
  });

  it("prefers the document date", () => {
    expect(
      effectiveSourceDate({ ...mail("2026-03-10"), issueDate: "2026-01-02" }),
    ).toBe("2026-01-02");
  });
});
