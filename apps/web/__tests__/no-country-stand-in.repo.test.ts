import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A company states its country and the currency of its books. Code that lacks
 * one of them must fail, never go on with Greece or the euro.
 */
const ROOT = path.resolve(__dirname, "../../..");
const SEARCHED = ["apps/web", "packages"];
const LEFT_OUT =
  /(^|\/)(node_modules|\.next|dist|coverage|__tests__|demo|country-gr)\/|(^|\/)(seed|test-utils)\.ts$|\.test\.tsx?$/;

const VALUE = `["'](?:EUR|GR)["']`;
/** Any name that ends in currency or country, with or without "Code". */
const NAME = "\\w*(?:[Cc]urrency|[Cc]ountry)(?:Code)?";
/** Matched against the whole file: a stand-in may sit on the next line. */
const STAND_INS = [
  `(?:\\?\\?|\\|\\|)\\s*${VALUE}`,
  `\\.default\\(\\s*${VALUE}`,
  `\\buseState(?:<[^>]*>)?\\(\\s*${VALUE}`,
  // An assignment, a parameter default or a JSX attribute, never a comparison.
  // The lookbehind leaves out a type name, as in `x: SupportedCurrencyCode = `.
  `(?<![:|<]\\s{0,9})\\b${NAME}(?:\\??\\s*:\\s*[\\w |]+)?\\s*(?<![=!<>])=(?!=)\\s*\\{?\\s*${VALUE}`,
];

/** The line, counted from 1, and the text of every stand-in in `source`. */
function standIns(source: string): string[] {
  return STAND_INS.flatMap((pattern) =>
    [...source.matchAll(new RegExp(pattern, "g"))].map((match) => {
      const line = source.slice(0, match.index).split("\n").length;
      return `${line} ${match[0].replace(/\s+/g, " ")}`;
    }),
  );
}

function sources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const file = `${dir}/${entry.name}`;
      if (LEFT_OUT.test(entry.isDirectory() ? `${file}/` : file)) return [];
      if (entry.isDirectory()) return sources(file);
      return /\.tsx?$/.test(entry.name) ? [file] : [];
    },
  );
}

describe("no stand-in for a company's country or currency", () => {
  it.each([
    'const base = org?.currency ?? "EUR";',
    'const base = org?.currency ??\n  "EUR";',
    "const code = org.countryCode || 'GR';",
    'currency: z.string().default("EUR"),',
    'function total(currency = "EUR") {',
    'function rates(countryCode: string = "GR") {',
    'const defaultCurrency = "EUR";',
    'defaultCurrency="EUR";',
    '<Total currency="EUR" />',
    '<Total baseCurrency={"EUR"} />',
    'useState("EUR")',
    'useState<CurrencyCode>("EUR")',
  ])("catches %s", (source) => {
    expect(standIns(source)).not.toEqual([]);
  });

  it.each([
    'if (currency === "EUR") return;',
    'if (orgCountry !== "GR") return;',
    'currencyCode: "EUR",',
  ])("lets %s be", (source) => {
    expect(standIns(source)).toEqual([]);
  });

  it("finds none in the app and the packages", () => {
    const files = SEARCHED.flatMap(sources);
    expect(files.length).toBeGreaterThan(500);
    const found = files.flatMap((file) =>
      standIns(readFileSync(path.join(ROOT, file), "utf8")).map(
        (at) => `${file}:${at}`,
      ),
    );
    expect(found).toEqual([]);
  });
});
