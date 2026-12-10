import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CAVEAT_TEXT } from "@/lib/tool-catalogue/meta";

// Every caveat code a tool can return needs a card line in each locale.
// The card falls back to the English text when a key is missing.
const messagesDir = path.resolve(__dirname, "../messages");
const codes = Object.keys(CAVEAT_TEXT);

function cardCaveats(locale: string): Record<string, unknown> {
  const tree = JSON.parse(
    fs.readFileSync(path.join(messagesDir, `${locale}.json`), "utf-8"),
  );
  return tree.ai.tool.card.caveat;
}

describe.each(["en", "el", "es"])("caveat messages (%s)", (locale) => {
  const messages = cardCaveats(locale);

  it("has a line for every caveat code", () => {
    const missing = codes.filter(
      (code) => typeof messages[code] !== "string" || !messages[code],
    );
    expect(missing).toEqual([]);
  });

  it("has no line for a code the tools no longer return", () => {
    expect(Object.keys(messages).filter((k) => !codes.includes(k))).toEqual([]);
  });
});

describe("caveat messages in el and es", () => {
  it.each(["el", "es"])("do not repeat the English text (%s)", (locale) => {
    const messages = cardCaveats(locale);
    const same = codes.filter(
      (code) =>
        messages[code] === CAVEAT_TEXT[code as keyof typeof CAVEAT_TEXT],
    );
    expect(same).toEqual([]);
  });
});
