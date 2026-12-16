import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// A revalidatePath or redirect to a path with no page does nothing useful
// (or sends the user to a 404). Every literal path must match a real page
// or route handler under app/.

const WEB_ROOT = join(__dirname, "..");
const APP_DIR = join(WEB_ROOT, "app");
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "public"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), out);
    } else {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const files = walk(WEB_ROOT);

/** URL segments of a page or route file, without route groups. */
function routeSegments(file: string): string[] | null {
  const parts = relative(APP_DIR, file).split(sep);
  const name = parts.pop() ?? "";
  if (!/^(page|route)\.(tsx|ts)$/.test(name)) return null;
  return parts.filter((p) => !/^\(.*\)$/.test(p));
}

const routes = files
  .filter((f) => f.startsWith(APP_DIR + sep))
  .map(routeSegments)
  .filter((s): s is string[] => s !== null);

function segmentMatches(pattern: string, segment: string): boolean {
  return pattern.startsWith("[") || pattern === segment;
}

function matchesRoute(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  return routes.some((route) => {
    for (let i = 0; i < route.length; i++) {
      const pattern = route[i];
      if (pattern.startsWith("[[...") || pattern.startsWith("[...")) {
        const optional = pattern.startsWith("[[");
        return optional || segments.length > i;
      }
      if (i >= segments.length) return false;
      if (!segmentMatches(pattern, segments[i])) return false;
    }
    return route.length === segments.length;
  });
}

const CALL = /\b(revalidatePath|redirect)\(\s*(["'`])([^"'`]*)\2/g;

function literalPaths(): { file: string; call: string; path: string }[] {
  const found: { file: string; call: string; path: string }[] = [];
  for (const file of files) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(CALL)) {
      const path = m[3];
      // Paths built at run time or with a query string are not checked.
      if (!path.startsWith("/") || path.includes("${") || path.includes("?"))
        continue;
      found.push({
        file: relative(WEB_ROOT, file).split(sep).join("/"),
        call: m[1],
        path,
      });
    }
  }
  return found;
}

describe("route literals", () => {
  it("matches routes with groups, params and catch-alls", () => {
    expect(matchesRoute("/dashboard")).toBe(true);
    expect(matchesRoute("/settings/integrations/mydata")).toBe(true);
    expect(matchesRoute("/invoices/abc")).toBe(true);
    expect(matchesRoute("/settings/mydata")).toBe(false);
    expect(matchesRoute("/settings/company")).toBe(false);
    expect(matchesRoute("/settings/ai")).toBe(false);
  });

  it("finds literal paths to check", () => {
    expect(literalPaths().length).toBeGreaterThan(20);
  });

  it("has a page for every literal revalidatePath and redirect path", () => {
    const missing = literalPaths()
      .filter(({ path }) => !matchesRoute(path))
      .map(({ file, call, path }) => `${file}: ${call}("${path}")`);
    expect(missing).toEqual([]);
  });
});
