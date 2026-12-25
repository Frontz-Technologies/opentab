import { describe, it, expect } from "vitest";
import {
  FOLD_FROM,
  FOLD_TO,
  FOLD_PAIRS,
  foldSearchText,
} from "@/lib/text-search/search-fold";
import { escapeLike } from "@/lib/text-search";
import { encodeCursor, decodeCursor } from "@/lib/documents/search-cursor";
import { cleanSearchQuery } from "@/lib/documents/search";

const ID = "11111111-1111-4111-8111-111111111111";
const b64 = (s: string) => Buffer.from(s).toString("base64url");

describe("fold table", () => {
  it("has equal-length sides and no repeated source character", () => {
    expect(FOLD_FROM.length).toBe(FOLD_TO.length);
    expect(FOLD_PAIRS.length).toBe(FOLD_FROM.length);
    expect(new Set([...FOLD_FROM]).size).toBe([...FOLD_FROM].length);
  });
});

describe("foldSearchText", () => {
  it.each(["Αθήνα", "ΑΘΗΝΑ", "αθηνα", "Άθηνα", "ΆΘΉΝΑ"])(
    "folds %s to the same text",
    (s) => expect(foldSearchText(s)).toBe("αθηνα"),
  );

  it("folds final sigma, accents and Latin-1", () => {
    expect(foldSearchText("ΠΑΝΑΓΙΩΤΗΣ")).toBe("παναγιωτησ");
    expect(foldSearchText("παναγιώτης")).toBe("παναγιωτησ");
    expect(foldSearchText("Café ÀÉÎ")).toBe("cafe aei");
    expect(foldSearchText("ΐ ΰ ϊ ϋ")).toBe("ι υ ι υ");
  });

  it("folds the dotted and dotless i and the German sharp s", () => {
    expect(foldSearchText("İstanbul")).toBe("istanbul");
    expect(foldSearchText("ISTANBUL")).toBe("istanbul");
    expect(foldSearchText("ıstanbul")).toBe("istanbul");
    expect(foldSearchText("Işık")).toBe(foldSearchText("IŞIK"));
    expect(foldSearchText("Straße")).toBe("strasse");
    expect(foldSearchText("STRASSE")).toBe("strasse");
    expect(foldSearchText("STRAẞE")).toBe("strasse");
  });

  it("matches a decomposed accent typed as base letter plus mark", () => {
    expect(foldSearchText("ΑΘΗΝΑ".normalize("NFD"))).toBe("αθηνα");
    expect(foldSearchText("αθηνά")).toBe("αθηνα");
  });

  it("leaves emoji, digits and punctuation alone", () => {
    expect(foldSearchText("ACME Ltd")).toBe("acme ltd");
    expect(foldSearchText("A-12/3 \u{1F600}")).toBe("a-12/3 \u{1F600}");
  });
});

describe("escapeLike", () => {
  it.each([
    ["100%", "100!%"],
    ["a_b", "a!_b"],
    ["!x", "!!x"],
    ["plain", "plain"],
    ["%_!", "!%!_!!"],
  ])("%s", (input, expected) => expect(escapeLike(input)).toBe(expected));
});

describe("cursor", () => {
  it.each([null, "2026-03-01"])("round trips with date %s", (d) => {
    const c = { d, t: "invoice" as const, i: ID };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });

  it.each([
    ["empty", ""],
    ["not base64url", "not base64!"],
    ["unknown type", b64(JSON.stringify({ d: null, t: "other", i: ID }))],
    [
      "extra key",
      b64(JSON.stringify({ d: null, t: "source", i: ID, org: "x" })),
    ],
    ["bad id", b64(JSON.stringify({ d: null, t: "source", i: "x" }))],
    ["bad date", b64(JSON.stringify({ d: "2026-13-45", t: "source", i: ID }))],
    ["10 KB", "A".repeat(10_000)],
    ["broken json", b64("{")],
    ["an array", b64("[]")],
  ])("rejects %s", (_name, raw) => expect(decodeCursor(raw)).toBeNull());
});

describe("cleanSearchQuery", () => {
  it("removes control characters and collapses white space", () => {
    expect(cleanSearchQuery("a\u0000b\nc\td")).toBe("a b c d");
    expect(cleanSearchQuery("  x   y  ")).toBe("x y");
    expect(cleanSearchQuery("\u0000\u0000")).toBe("");
  });

  it("drops lone surrogates and keeps real emoji", () => {
    expect(cleanSearchQuery("ab\ud83d")).toBe("ab");
    expect(cleanSearchQuery("\ude00ab")).toBe("ab");
    expect(cleanSearchQuery("a\u{1F600}")).toBe("a\u{1F600}");
  });

  it("caps the length", () => {
    expect(cleanSearchQuery("A".repeat(10_000))).toHaveLength(64);
  });
});
