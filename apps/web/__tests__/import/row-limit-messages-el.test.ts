import { describe, it, expect } from "vitest";
import el from "@/messages/el.json";
import es from "@/messages/es.json";
import type { validateRows } from "@/lib/import/core/validator";
import { validateWorded } from "../helpers/import-messages";
import { expensesImporter } from "@/lib/import/importers/expenses";
import { contactsImporter } from "@/lib/import/importers/contacts";

function messagesOf(
  importer: Parameters<typeof validateRows>[2],
  row: Record<string, string>,
  texts: Record<string, unknown>,
): string[] {
  const mapping = Object.fromEntries(Object.keys(row).map((k) => [k, k]));
  const r = validateWorded([[row], mapping, importer, "org-1", "us"], texts)[0];
  return r.kind === "blocked" ? r.messages : [];
}

describe.each([
  ["el", el.import],
  ["es", es.import],
] as const)("%s: row limit messages", (_locale, messages) => {
  const texts: Record<string, unknown> = messages;

  it("an impossible date", () => {
    const out = messagesOf(
      expensesImporter as never,
      { expenseDate: "2026-02-31", total: "10" },
      texts,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("expenseDate");
    expect(out[0]).not.toMatch(/Invalid|ISO/);
  });

  it("text longer than its column", () => {
    const out = messagesOf(
      contactsImporter as never,
      { company: "Acme", vatNumber: "1".repeat(60) },
      texts,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("vatNumber");
    expect(out[0]).toContain("50");
    expect(out[0]).not.toMatch(/Too big|expected/);
  });

  it("a company-only name over 255 gives one message, not two", () => {
    const out = messagesOf(
      contactsImporter as never,
      { company: "a".repeat(256) },
      texts,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("company");
    expect(out[0]).toContain("255");
  });

  it("first and last name together over 255 is named as the cause", () => {
    const out = messagesOf(
      contactsImporter as never,
      { firstName: "a".repeat(200), lastName: "b".repeat(100) },
      texts,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("lastName");
  });

  it("the messages hold no English schema text", () => {
    const all = [
      ...messagesOf(
        expensesImporter as never,
        { expenseDate: "2026-02-31", total: "10" },
        texts,
      ),
      ...messagesOf(
        contactsImporter as never,
        { company: "Acme", vatNumber: "1".repeat(60) },
        texts,
      ),
    ];
    for (const m of all) expect(m).not.toMatch(/Invalid|Too big|expected/);
  });
});
