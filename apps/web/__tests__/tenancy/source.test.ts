import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const SCAN_DIRS = ["lib", "app", "components", "hooks"];
const SCAN_FILES = ["worker.ts"];
const SCOPE = "lib/tenancy/scope.ts";

const rel = (p: string) => p.split(path.sep).join("/");

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
}

const files: string[] = [];
for (const dir of SCAN_DIRS) {
  const full = path.join(WEB_ROOT, dir);
  if (fs.existsSync(full)) walk(full, files);
}
for (const file of SCAN_FILES) {
  const full = path.join(WEB_ROOT, file);
  if (fs.existsSync(full)) files.push(full);
}

const texts = new Map<string, string>(
  files.map((f) => [
    rel(path.relative(WEB_ROOT, f)),
    fs.readFileSync(f, "utf8"),
  ]),
);

describe("tenancy source scan", () => {
  it("sets app.* only in lib/tenancy/scope.ts", () => {
    const offenders = [...texts]
      .filter(([p, t]) => p !== SCOPE && /set_config\(\s*['"`]app\./.test(t))
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });

  it("never uses a session-level setting", () => {
    const offenders = [...texts]
      .filter(
        ([, t]) =>
          /set_config\([^)]*,\s*false\s*\)/.test(t) ||
          /\bSET\s+(LOCAL\s+|SESSION\s+)?app\./i.test(t),
      )
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });

  it("uses no named prepared statement", () => {
    const offenders = [...texts]
      .filter(([, t]) => /\.prepare\(\s*["'`]/.test(t))
      .map(([p]) => p);
    expect(offenders).toEqual([]);
  });

  it("scans the source", () => {
    expect(texts.has(SCOPE)).toBe(true);
    expect(texts.size).toBeGreaterThan(50);
  });
});
