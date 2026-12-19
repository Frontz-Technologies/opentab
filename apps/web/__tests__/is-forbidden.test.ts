import { describe, expect, it } from "vitest";
import { isForbidden } from "@/components/forms/is-forbidden";

describe("isForbidden", () => {
  it("is true for each shape a refused action returns", () => {
    expect(isForbidden({ success: false, error: "forbidden" })).toBe(true);
    expect(isForbidden({ success: false, error: { _: ["forbidden"] } })).toBe(
      true,
    );
    expect(isForbidden({ ok: false, code: "forbidden" })).toBe(true);
  });

  it("is false for another error, a success and a non-object", () => {
    expect(isForbidden({ success: false, error: "notFound" })).toBe(false);
    expect(isForbidden({ success: false, error: { _: ["invalid"] } })).toBe(
      false,
    );
    expect(isForbidden({ success: true })).toBe(false);
    expect(isForbidden(null)).toBe(false);
    expect(isForbidden("forbidden")).toBe(false);
  });
});
