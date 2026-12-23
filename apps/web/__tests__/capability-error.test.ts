import { describe, expect, it } from "vitest";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import {
  createProductSchema,
  updateProductSchema,
} from "@/lib/entities/product";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

function translator(messages: { common: Record<string, unknown> }) {
  return (key: string) =>
    key
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        messages.common,
      ) as string;
}

describe("capabilityErrorMessage: number input", () => {
  it("a refused number carries a key, not English", () => {
    const created = createProductSchema.safeParse({
      name: "A",
      unitPrice: null,
      unit: "item",
      taxCategory: "standard",
    });
    expect(created.success).toBe(false);
    if (!created.success) {
      expect(created.error.issues.map((i) => i.message)).toContain(
        "number_invalid",
      );
    }
    const updated = updateProductSchema.safeParse({ unitPrice: "" });
    expect(updated.success).toBe(false);
    if (!updated.success) {
      expect(updated.error.issues.map((i) => i.message)).toContain(
        "number_invalid",
      );
    }
  });

  it("a bad VAT rate carries the same key", () => {
    const parsed = updateProductSchema.safeParse({ vatRate: "abc" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message)).toEqual([
        "number_invalid",
      ]);
    }
  });

  it("an over-long number string is refused with the same key", () => {
    const parsed = updateProductSchema.safeParse({
      unitPrice: "1".repeat(5000) + "x",
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((i) => i.message)).toEqual([
        "number_invalid",
      ]);
    }
  });

  it.each(["number_invalid", "number_not_whole", "number_out_of_range"])(
    "translates %s per locale",
    (code) => {
      const error = {
        code: "invalid_input" as const,
        message: code,
        issues: [{ path: "unitPrice", message: code }],
      };
      const texts = [en, el, es].map((m) =>
        capabilityErrorMessage(error, translator(m)),
      );
      expect(new Set(texts).size).toBe(3);
      for (const t of texts) expect(t).not.toBe(code);
      expect(texts[1]).toMatch(/[Α-Ωα-ω]/);
    },
  );

  it("leaves other field messages as they are", () => {
    const error = {
      code: "invalid_input" as const,
      message: "x",
      issues: [{ path: "email", message: "Invalid email" }],
    };
    expect(capabilityErrorMessage(error, translator(en))).toBe("Invalid email");
  });
});
