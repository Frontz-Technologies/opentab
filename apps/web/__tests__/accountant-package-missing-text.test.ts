import { describe, it, expect } from "vitest";
import {
  loadMissingTranslator,
  renderMissingText,
  resolveLocale,
} from "@/lib/accountant-package/missing-text";

const lines = [
  {
    section: "received" as const,
    date: "2026-03-15",
    counterparty: "Supplier",
    number: "S-4",
  },
  {
    section: "issued" as const,
    date: "2026-03-20",
    counterparty: null,
    number: " ",
  },
];

describe("resolveLocale", () => {
  it.each(["en", "el", "es"])("keeps %s", (l) => {
    expect(resolveLocale(l)).toBe(l);
  });

  it.each([undefined, null, "", "fr", "EN", 5])(
    "falls back to en for %s",
    (l) => {
      expect(resolveLocale(l)).toBe("en");
    },
  );
});

describe("renderMissingText", () => {
  it("writes English text", async () => {
    const { t } = await loadMissingTranslator("en");
    expect(renderMissingText(t, lines)).toBe(
      [
        "Documents without a file",
        "",
        "These documents have no file attached. Add the files and build the package again.",
        "Cancelled and draft documents are left out on purpose.",
        "",
        "Received | 2026-03-15 | Supplier | S-4",
        "Issued | 2026-03-20 | - | -",
        "",
      ].join("\n"),
    );
  });

  it("writes Greek and Spanish text", async () => {
    const el = await loadMissingTranslator("el");
    const elText = renderMissingText(el.t, lines);
    expect(elText).toContain("Ληφθέντα | 2026-03-15 | Supplier | S-4");
    expect(elText).toContain("πρόχειρα");
    const es = await loadMissingTranslator("es");
    const esText = renderMissingText(es.t, lines);
    expect(esText).toContain("Recibidos | 2026-03-15 | Supplier | S-4");
    expect(esText).toContain("borradores");
  });

  it("uses English for an unknown locale", async () => {
    const { t, locale } = await loadMissingTranslator("de");
    expect(locale).toBe("en");
    expect(renderMissingText(t, lines)).toContain("Documents without a file");
  });
});
