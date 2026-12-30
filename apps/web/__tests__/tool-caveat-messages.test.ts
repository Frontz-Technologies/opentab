import { describe, expect, it } from "vitest";
import { CAVEAT_TEXT } from "@/lib/capabilities/areas/insights/meta";
import elMessages from "../messages/el.json";
import enMessages from "../messages/en.json";
import esMessages from "../messages/es.json";

// Every caveat code a tool can return needs a card line in each locale.
// The card falls back to the English text when a key is missing.
const MESSAGES = { en: enMessages, el: elMessages, es: esMessages };
const codes = Object.keys(CAVEAT_TEXT);
// Codes no tool returns now. Their lines stay for tool results saved in old threads.
const RETIRED = ["supplier_credit_notes_not_modelled"];

function cardCaveats(locale: string): Record<string, unknown> {
  return MESSAGES[locale as keyof typeof MESSAGES].ai.tool.card.caveat;
}

describe.each(["en", "el", "es"])("caveat messages (%s)", (locale) => {
  const messages = cardCaveats(locale);

  it("has a line for every caveat code", () => {
    const missing = [...codes, ...RETIRED].filter(
      (code) => typeof messages[code] !== "string" || !messages[code],
    );
    expect(missing).toEqual([]);
  });

  it("has no line for a code the tools no longer return", () => {
    expect(
      Object.keys(messages).filter(
        (k) => !codes.includes(k) && !RETIRED.includes(k),
      ),
    ).toEqual([]);
  });
});

describe("caveat messages in el and es", () => {
  it.each(["el", "es"])("do not repeat the English text (%s)", (locale) => {
    const messages = cardCaveats(locale);
    const en = cardCaveats("en");
    const same = codes.filter(
      (code) =>
        messages[code] === en[code] ||
        messages[code] === CAVEAT_TEXT[code as keyof typeof CAVEAT_TEXT],
    );
    expect(same).toEqual([]);
  });
});
