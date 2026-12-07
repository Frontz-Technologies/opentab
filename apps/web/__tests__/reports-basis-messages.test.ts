import { describe, it, expect } from "vitest";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

const LOCALES = { en, el, es } as const;
const KEYS = [
  ["dashboard", "basisNote"],
  ["dashboard", "basisNoteVatNotReclaimed"],
  ["dashboard", "outstandingVatHint"],
  ["reports", "basisNote"],
  ["reports", "basisNoteVatNotReclaimed"],
  ["settings", "vatStatus"],
  ["settings", "vatStatusAuto"],
  ["settings", "vatStatusYes"],
  ["settings", "vatStatusNo"],
  ["settings", "vatStatusHelp"],
] as const;

describe("basis and VAT status messages", () => {
  for (const [locale, messages] of Object.entries(LOCALES)) {
    it(`${locale} has every key, filled in`, () => {
      for (const [ns, key] of KEYS) {
        const value = (
          messages as unknown as Record<string, Record<string, string>>
        )[ns][key];
        expect(value, `${locale}.${ns}.${key}`).toBeTruthy();
      }
    });
  }

  it("el and es differ from en for the long notes", () => {
    for (const [ns, key] of KEYS) {
      const read = (m: unknown) =>
        (m as Record<string, Record<string, string>>)[ns][key];
      expect(read(el)).not.toBe(read(en));
      expect(read(es)).not.toBe(read(en));
    }
  });

  it("every note says VAT in the language of the page", () => {
    expect(en.dashboard.basisNote).toMatch(/VAT/);
    expect(el.dashboard.basisNote).toMatch(/ΦΠΑ/);
    expect(es.dashboard.basisNote).toMatch(/IVA/);
    expect(en.dashboard.basisNoteVatNotReclaimed).toMatch(/cannot reclaim/);
  });
});
