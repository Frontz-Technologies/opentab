import { describe, it, expect } from "vitest";
import { addDaysIso } from "@/lib/iso-date";

// Pure UTC date math: the result does not depend on the runner's zone.
describe("addDaysIso", () => {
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

  it("gives an empty string for an empty or malformed date", () => {
    expect(addDaysIso("", 5)).toBe("");
    expect(addDaysIso("not-a-date", 5)).toBe("");
  });
});
