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
const NAME =
  "(?:currency|currencyCode|baseCurrency|country|countryCode|orgCountry)";
const STAND_INS = [
  new RegExp(`(?:\\?\\?|\\|\\|)\\s*${VALUE}`),
  new RegExp(`\\.default\\(\\s*${VALUE}\\s*\\)`),
  new RegExp(`\\b${NAME}(?:\\??: *[\\w |]+)? = ${VALUE}`),
];
const isStandIn = (line: string) => STAND_INS.some((p) => p.test(line));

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
    "const code = org.countryCode || 'GR';",
    'currency: z.string().default("EUR"),',
    'function total(currency = "EUR") {',
    'function rates(countryCode: string = "GR") {',
  ])("catches %s", (line) => {
    expect(isStandIn(line)).toBe(true);
  });

  it.each(['if (currency === "EUR") return;', 'currencyCode: "EUR",'])(
    "lets %s be",
    (line) => {
      expect(isStandIn(line)).toBe(false);
    },
  );

  it("finds none in the app and the packages", () => {
    const files = SEARCHED.flatMap(sources);
    expect(files.length).toBeGreaterThan(500);
    const found = files.flatMap((file) =>
      readFileSync(path.join(ROOT, file), "utf8")
        .split("\n")
        .flatMap((line, i) =>
          isStandIn(line) ? [`${file}:${i + 1} ${line.trim()}`] : [],
        ),
    );
    expect(found).toEqual([]);
  });
});
