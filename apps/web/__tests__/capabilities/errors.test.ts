import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  CapabilityError,
  toErrorDto,
  issuesFromZod,
  CAPABILITY_ERROR_CODES,
} from "@/lib/capabilities/core/errors";

describe("CapabilityError", () => {
  it("converts a minimal error to a dto", () => {
    const e = new CapabilityError("conflict", "x");
    expect(toErrorDto(e)).toEqual({ code: "conflict", message: "x" });
  });

  it("omits empty issues and nextActions arrays", () => {
    const e = new CapabilityError("conflict", "x", {
      issues: [],
      nextActions: [],
    });
    const dto = toErrorDto(e);
    expect(dto).not.toHaveProperty("issues");
    expect(dto).not.toHaveProperty("nextActions");
  });

  it("keeps non-empty nextActions", () => {
    const e = new CapabilityError("conflict", "x", { nextActions: ["a"] });
    expect(toErrorDto(e)).toEqual({
      code: "conflict",
      message: "x",
      nextActions: ["a"],
    });
  });

  it("is an Error named CapabilityError", () => {
    const e = new CapabilityError("internal", "boom");
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("CapabilityError");
  });
});

describe("issuesFromZod", () => {
  it("joins nested paths with dots", () => {
    const schema = z.object({ a: z.object({ b: z.number() }) });
    const result = schema.safeParse({ a: { b: "x" } });
    if (result.success) throw new Error("expected failure");
    expect(issuesFromZod(result.error)).toEqual([
      { path: "a.b", message: expect.any(String) },
    ]);
  });

  it("uses 'input' for root-level issues", () => {
    const result = z.string().safeParse(1);
    if (result.success) throw new Error("expected failure");
    expect(issuesFromZod(result.error)[0].path).toBe("input");
  });
});

describe("CAPABILITY_ERROR_CODES", () => {
  it("contains exactly the 11 codes in order", () => {
    expect(CAPABILITY_ERROR_CODES).toEqual([
      "invalid_input",
      "forbidden",
      "not_found",
      "conflict",
      "invalid_state",
      "unavailable",
      "idempotency_mismatch",
      "dry_run_unsupported",
      "output_too_large",
      "external_failed",
      "internal",
    ]);
  });
});
