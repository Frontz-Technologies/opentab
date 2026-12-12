import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { addDaysIso } from "@/lib/iso-date";

// The old browser-local date math only went wrong in a zone with a clock change.
describe("addDaysIso", () => {
  const originalTz = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = "Europe/Athens";
  });
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it("control: the old local-time math loses a day across the clock change", () => {
    const due = new Date("2026-03-27");
    due.setDate(due.getDate() + 3);
    expect(due.toISOString().split("T")[0]).toBe("2026-03-29");
  });

  it("adds days across the late-March clock change", () => {
    expect(addDaysIso("2026-03-27", 3)).toBe("2026-03-30");
  });

  it("rolls over a month end", () => {
    expect(addDaysIso("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
  });

  it("handles a leap day", () => {
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDaysIso("2028-02-28", 2)).toBe("2028-03-01");
    expect(addDaysIso("2026-02-28", 1)).toBe("2026-03-01");
  });

  it("returns the same day for zero", () => {
    expect(addDaysIso("2026-06-15", 0)).toBe("2026-06-15");
  });
});
