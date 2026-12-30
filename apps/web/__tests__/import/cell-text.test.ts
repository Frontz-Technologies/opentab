import { describe, expect, it } from "vitest";
import { cellText } from "@/lib/import/core/cell-text";

describe("cellText", () => {
  it("removes blanks and zero-width characters at the ends only", () => {
    expect(cellText("  a\t \u00a0")).toBe("a");
    expect(cellText("\u200bINV-1\u2060")).toBe("INV-1");
    expect(cellText("\ufeffa\u200d")).toBe("a");
    expect(cellText(" a b ")).toBe("a b");
  });

  it("keeps a zero-width joiner inside the text", () => {
    expect(cellText("a\u200db")).toBe("a\u200db");
  });

  it("reads one character as one", () => {
    expect(cellText("e\u0301")).toBe("\u00e9");
  });

  it("gives an empty string for a number, null or undefined", () => {
    expect(cellText(42)).toBe("");
    expect(cellText(null)).toBe("");
    expect(cellText(undefined)).toBe("");
  });
});
