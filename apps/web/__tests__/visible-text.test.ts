import { describe, expect, it } from "vitest";
import { hasVisibleText } from "@/lib/visible-text";

describe("hasVisibleText", () => {
  it.each([
    "",
    "   \n\t",
    "\u200B\u200D \uFEFF",
    "\u00AD",
    "\u00AD\u2060 \u200E",
  ])("is false for %j", (text) => {
    expect(hasVisibleText(text)).toBe(false);
  });

  it.each(["a", " hi ", "\u00ADa\u00AD", "\u200Bx", "👩\u200D💻"])(
    "is true for %j",
    (text) => {
      expect(hasVisibleText(text)).toBe(true);
    },
  );
});
