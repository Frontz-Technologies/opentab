import { describe, it, expect } from "vitest";
import { canUseSource } from "@/app/(app)/documents/use-source";

describe("canUseSource only offers Use source when an expense exists", () => {
  it.each([
    ["mydata_received", "expense-1", false, true],
    ["mydata_transmitted", "expense-1", false, true],
    ["mydata_received", null, false, false],
    ["mydata_transmitted", null, false, false],
    ["mydata_received", "expense-1", true, false],
    ["email", "expense-1", false, false],
    [null, "expense-1", false, false],
  ])(
    "canUseSource(%o, %o, %o) is %o",
    (recordSource, expenseId, needsPerson, expected) => {
      expect(canUseSource(recordSource, expenseId, needsPerson)).toBe(expected);
    },
  );
});
