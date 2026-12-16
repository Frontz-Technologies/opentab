import { describe, it, expect } from "vitest";
import { clampPage } from "@/lib/pagination";

describe("clampPage", () => {
  it("keeps a page that exists", () => {
    expect(clampPage(2, 60, 25)).toBe(2);
    expect(clampPage(3, 60, 25)).toBe(3);
  });

  it("moves a page past the end to the last page", () => {
    expect(clampPage(9, 60, 25)).toBe(3);
    expect(clampPage(2, 25, 25)).toBe(1);
  });

  it("stays on page 1 when there is nothing", () => {
    expect(clampPage(5, 0, 25)).toBe(1);
  });
});
