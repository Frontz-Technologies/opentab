import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import el from "@/messages/el.json";
import es from "@/messages/es.json";

// A client without a name or tax id comes from the readers as "": the reports page and the
// dashboard chart say reports.unnamedClient instead, in every language.
describe("reports.unnamedClient", () => {
  it.each([
    ["en", en, "Unnamed client"],
    ["el", el, "Πελάτης χωρίς όνομα"],
    ["es", es, "Cliente sin nombre"],
  ])("exists in %s", (_l, messages, text) => {
    expect(
      (messages as { reports: Record<string, string> }).reports.unnamedClient,
    ).toBe(text);
  });
});
