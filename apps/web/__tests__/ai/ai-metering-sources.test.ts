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

describe("model creation is metered", () => {
  it("passes a usage context to every createAiProvider and createChatModel call", () => {
    const missing: string[] = [];
    for (const file of sources(ROOT)) {
      const rel = relative(ROOT, file).replace(/\\/g, "/");
      if (rel === "lib/ai/provider.ts") continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(
        /\b(createAiProvider|createChatModel)\(/g,
      )) {
        // The call's argument list ends at its matching close parenthesis.
        let depth = 1;
        let i = m.index! + m[0].length;
        const start = i;
        for (; i < text.length && depth > 0; i++) {
          if (text[i] === "(") depth++;
          if (text[i] === ")") depth--;
        }
        const args = text.slice(start, i - 1);
        if (!/\b(usage|feature)\b/.test(args)) missing.push(`${rel}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("only lib/ai/provider.ts builds provider models", () => {
    const offenders = sources(ROOT)
      .filter((f) => !f.replace(/\\/g, "/").endsWith("lib/ai/provider.ts"))
      .filter((f) => /createOpenAI\(/.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(offenders).toEqual([]);
  });
});
