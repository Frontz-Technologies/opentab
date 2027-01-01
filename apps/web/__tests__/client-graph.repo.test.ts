import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A client component imports the books (money, totals). Anything the books
// reach ends in the browser bundle, where a server-only module fails the build.

const root = resolve(__dirname, "..");
const IMPORTS =
  /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

function fileOf(from: string, spec: string): string | null {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return null;
  const base = spec.startsWith("@/")
    ? join(root, spec.slice(2))
    : resolve(dirname(from), spec);
  return (
    [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(
      (path) => existsSync(path) && statSync(path).isFile(),
    ) ?? null
  );
}

/** Every module `entry` reaches by a value import, with the specifiers it names. */
function reachedFrom(entry: string) {
  const seen = new Set<string>();
  const specifiers = new Set<string>();
  const queue = [entry];
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    for (const match of readFileSync(path, "utf8").matchAll(IMPORTS)) {
      const spec = match[1] ?? match[2];
      specifiers.add(spec);
      const next = fileOf(path, spec);
      if (next) queue.push(next);
    }
  }
  return { seen, specifiers };
}

/** `@opentab/db/rules` holds plain lists; the test below keeps it that way. */
const BROWSER_SAFE = ["decimal.js", "@opentab/db/rules"];

describe("what a browser bundle may reach of the books", () => {
  const { seen, specifiers } = reachedFrom(join(root, "lib/books/client.ts"));

  it("is nothing with a server dependency", () => {
    expect(
      [...specifiers].filter(
        (spec) => !spec.startsWith(".") && !BROWSER_SAFE.includes(spec),
      ),
    ).toEqual([]);
    expect(
      [...seen].filter((path) => !path.startsWith(join(root, "lib/books"))),
    ).toEqual([]);
  });

  it("takes from packages/db a file that imports nothing", () => {
    const rules = resolve(root, "../../packages/db/src/rules.ts");
    expect([...reachedFrom(rules).specifiers]).toEqual([]);
  });
});

// A provider's pure reading imports it: no connection and no server module.
describe("what the pure part of the inbox reaches", () => {
  const { seen, specifiers } = reachedFrom(join(root, "lib/inbox/client.ts"));

  it("is nothing of the database beyond its table definitions", () => {
    expect(
      [...specifiers].filter(
        (spec) =>
          !spec.startsWith(".") &&
          spec !== "zod" &&
          spec !== "@opentab/db/schema",
      ),
    ).toEqual([]);
    expect(
      [...seen].filter((path) => !path.startsWith(join(root, "lib/inbox"))),
    ).toEqual([]);
  });
});

describe("what the books reach", () => {
  const { seen, specifiers } = reachedFrom(join(root, "lib/books/index.ts"));

  it("is no module of lib/inbox", () => {
    const documents = join(root, "lib/inbox");
    expect([...seen].filter((path) => path.startsWith(documents))).toEqual([]);
  });

  it("is nothing that only a server may load", () => {
    expect(specifiers.has("server-only")).toBe(false);
  });
});

describe.each(["expenses", "import", "business-lookup"])(
  "what the browser reaches of lib/%s",
  (module) => {
    const { seen, specifiers } = reachedFrom(
      join(root, `lib/${module}/client.ts`),
    );

    it("is nothing of the server or the database", () => {
      expect(
        [...specifiers].filter((spec) =>
          /^(server-only$|node:|postgres$|drizzle-orm|@opentab\/db(?!\/rules$))/.test(
            spec,
          ),
        ),
      ).toEqual([]);
      expect(
        [...seen].filter((path) => /lib[\\/](tenancy[\\/]|db\.ts)/.test(path)),
      ).toEqual([]);
    });
  },
);
