import { describe, expect, it } from "vitest";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import {
  createContactSchema,
  updateContactSchema,
} from "@/lib/entities/contact";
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

describe("capabilityErrorMessage: contact name", () => {
  it("a create refusal carries a key, not English", () => {
    const parsed = createContactSchema.safeParse({
      type: "client",
      classification: "business",
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(parsed.error.issues.map((i) => i.message)).toContain(
      "contact_name_required",
    );
  });

  it.each([
    ["contact_name_required", "company"],
    ["number_invalid", "unitPrice"],
    ["number_not_whole", "defaultPaymentTerms"],
    ["number_out_of_range", "unitPrice"],
    ["start_year_in_future", "businessStartYear"],
    ["tax_id_unreadable", "vatNumber"],
    ["tax_id_too_long", "vatNumber"],
  ])("translates %s per locale", (code, path) => {
    const error = {
      code: "invalid_input" as const,
      message: code,
      issues: [{ path, message: code }],
    };
    const texts = [en, el, es].map((m) =>
      capabilityErrorMessage(error, translator(m)),
    );
    expect(new Set(texts).size).toBe(3);
    for (const t of texts) expect(t).not.toBe(code);
    expect(texts[1]).toMatch(/[Α-Ωα-ω]/);
  });

  it("leaves other field messages as they are", () => {
    const error = {
      code: "invalid_input" as const,
      message: "x",
      issues: [{ path: "email", message: "Invalid email" }],
    };
    expect(capabilityErrorMessage(error, translator(en))).toBe("Invalid email");
  });
});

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
});
