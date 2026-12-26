import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(ROOT, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  for (const c of [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

/** Imports that exist at run time: a type-only import is erased. */
function runtimeImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const m of src.matchAll(
    /^(?:import|export)\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/gm,
  )) {
    if (!m[1]) found.push(m[2]);
  }
  return found;
}

describe("lib/invoicing", () => {
  // The PDF reader once imported lib/capabilities, which imports the accountant
  // package, which imports lib/invoicing: `next build` failed on that cycle.
  it("reaches lib/capabilities from none of its files at run time", () => {
    const dir = join(ROOT, "lib/invoicing");
    const start = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => join(dir, f));
    const seen = new Set<string>();
    const queue = [...start];
    const via = new Map<string, string>();
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const spec of runtimeImports(file)) {
        const next = resolveImport(file, spec);
        if (next && !seen.has(next)) {
          via.set(next, file);
          queue.push(next);
        }
      }
    }
    const reached = [...seen].filter((f) =>
      f.startsWith(join(ROOT, "lib/capabilities")),
    );
    expect(reached.map((f) => `${f} via ${via.get(f)}`)).toEqual([]);
  });
});
