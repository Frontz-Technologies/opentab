import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const WEB_ROOT = path.resolve(__dirname, "..", "..");

const ROLE_LITERAL =
  /role\s*[!=]==?\s*["'](owner|admin|member|accountant)["']|["'](owner|admin|member|accountant)["']\s*[!=]==?\s*\S*role/;

const SKIP_DIRS = new Set(["node_modules", ".next"]);

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
}

function collectViolations(): string[] {
  const files: string[] = [];
  for (const root of ["app", "lib"]) walk(path.join(WEB_ROOT, root), files);

  const violations: string[] = [];
  for (const file of files) {
    const relative = path.relative(WEB_ROOT, file).split(path.sep).join("/");
    if (relative.startsWith("lib/permissions/")) continue;
    fs.readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, index) => {
        if (ROLE_LITERAL.test(line)) {
          violations.push(`${relative}:${index + 1}: ${line.trim()}`);
        }
      });
  }
  return violations;
}

describe("the role rule lives in lib/permissions", () => {
  it("has no comparison with a role name outside it", () => {
    expect(collectViolations()).toEqual([]);
  });

  it("matches role comparisons and nothing else", () => {
    expect(ROLE_LITERAL.test('session.role === "owner"')).toBe(true);
    expect(ROLE_LITERAL.test('role !== "accountant"')).toBe(true);
    expect(ROLE_LITERAL.test('message.role === "assistant"')).toBe(false);
    expect(ROLE_LITERAL.test('can(role, "books.write")')).toBe(false);
  });
});
