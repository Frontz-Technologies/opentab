import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SKIP = new Set(["node_modules", ".next", "__tests__"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("model creation", () => {
  it("only lib/ai/provider.ts builds provider models, so every model is metered there", () => {
    const offenders = sources(ROOT)
      .filter((f) => !f.replace(/\\/g, "/").endsWith("lib/ai/provider.ts"))
      .filter((f) =>
        /@ai-sdk\/(openai|anthropic|google|mistral)["']/.test(
          readFileSync(f, "utf8"),
        ),
      )
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
