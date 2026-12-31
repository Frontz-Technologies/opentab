import { describe, it, expect } from "vitest";
import { datedSource } from "@/lib/inbox/source-date";

const fetchedAt = new Date("2020-01-15T10:00:00Z");
const mail = (date: unknown) => ({
  issueDate: null,
  rawPayloadJson: { mail: { date } },
  fetchedAt,
});

describe("datedSource", () => {
  it("keeps a real mail date, leap day included", () => {
    expect(datedSource(mail("2026-03-10")).date).toBe("2026-03-10");
    expect(datedSource(mail("2028-02-29")).date).toBe("2028-02-29");
  });

  it("falls back to the fetch day for a date that does not exist", () => {
    expect(datedSource(mail("2026-02-31")).date).toBe("2020-01-15");
    expect(datedSource(mail("2027-02-29")).date).toBe("2020-01-15");
    expect(datedSource(mail("0000-01-01")).date).toBe("2020-01-15");
    expect(datedSource(mail(42)).date).toBe("2020-01-15");
  });

  it("prefers the document date", () => {
    expect(
      datedSource({ ...mail("2026-03-10"), issueDate: "2026-01-02" }).date,
    ).toBe("2026-01-02");
  });
});
