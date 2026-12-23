import { describe, expect, it } from "vitest";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import {
  createContactSchema,
  updateContactSchema,
} from "@/lib/entities/contact";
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

  it("translates the refusal per locale", () => {
    const error = {
      code: "invalid_input" as const,
      message: "contact_name_required",
      issues: [{ path: "company", message: "contact_name_required" }],
    };
    const texts = [en, el, es].map((m) =>
      capabilityErrorMessage(error, translator(m)),
    );
    expect(new Set(texts).size).toBe(3);
    for (const t of texts) expect(t).not.toBe("contact_name_required");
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
