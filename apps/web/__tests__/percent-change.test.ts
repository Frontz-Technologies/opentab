import { describe, it, expect } from "vitest";
import { percentChange } from "@/lib/reports/percent-change";

describe("percentChange", () => {
  it.each([
    [150, 100, 50],
    [50, 100, -50],
    [610, 400, 52.5],
    [0, 100, -100],
  ])("%s against %s is %s%%", (current, previous, expected) => {
    expect(percentChange(current, previous)).toBe(expected);
  });

  it.each([
    [900, -400],
    [-400, -900],
    [100, 0],
    [100, null],
  ])("has no percentage for %s against %s", (current, previous) => {
    expect(percentChange(current, previous)).toBeNull();
  });
});
