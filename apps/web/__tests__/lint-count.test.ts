import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.resolve(__dirname, "../../../scripts/lint-count.mjs");

type Message = { ruleId: string | null; severity: 1 | 2 };

let tmp: string;

function warnings(n: number): Message[] {
  return Array.from({ length: n }, (_, i) => ({
    ruleId: `rule-${i}`,
    severity: 1 as const,
  }));
}

// Writes an ESLint JSON report and a package.json with the given ceiling
// (null = no --max-warnings), and returns the CLI args that point at them.
function writeFixtures(messages: Message[], ceiling: number | null) {
  const eslintPath = path.join(tmp, "eslint.json");
  const pkgPath = path.join(tmp, "package.json");
  fs.writeFileSync(
    eslintPath,
    JSON.stringify([{ filePath: "a.ts", messages }]),
  );
  fs.writeFileSync(
    pkgPath,
    JSON.stringify({
      scripts: {
        lint:
          ceiling === null ? "eslint ." : `eslint . --max-warnings ${ceiling}`,
      },
    }),
  );
  return ["--from", eslintPath, "--package", pkgPath];
}

function run(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lint-count-"));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("lint-count", () => {
  it("exits 0 when warnings are under the ceiling", () => {
    const r = run(writeFixtures(warnings(2), 5));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("lint: 2 warnings, 0 errors (ceiling 5)\n");
  });

  it("exits 0 when warnings equal the ceiling", () => {
    const r = run(writeFixtures(warnings(3), 3));
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("lint: 3 warnings, 0 errors (ceiling 3)\n");
  });

  it("exits 1 when warnings exceed the ceiling", () => {
    const r = run(writeFixtures(warnings(4), 3));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("lint: 4 warnings, 0 errors (ceiling 3)\n");
  });

  it("exits 1 on an error even when warnings are under the ceiling", () => {
    const r = run(writeFixtures([{ ruleId: "a", severity: 2 }], 5));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("lint: 0 warnings, 1 errors (ceiling 5)\n");
  });

  it("prints one line only without --by-rule", () => {
    const r = run(writeFixtures(warnings(2), 5));
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
  });

  it("lists rules by count, highest first, with --by-rule", () => {
    const r = run([
      ...writeFixtures(
        [
          { ruleId: "no-unused-vars", severity: 1 },
          { ruleId: "no-unused-vars", severity: 1 },
          { ruleId: "react/foo", severity: 1 },
          { ruleId: null, severity: 1 },
          { ruleId: "an-error-rule", severity: 2 },
        ],
        10,
      ),
      "--by-rule",
    ]);
    // Errors are not listed, so the rule counts add up to the warnings.
    expect(r.stdout.trimEnd().split("\n")).toEqual([
      "lint: 4 warnings, 1 errors (ceiling 10)",
      "  2 no-unused-vars",
      "  1 (no rule)",
      "  1 react/foo",
    ]);
  });

  it("--exact exits 1 when warnings are below the ceiling", () => {
    const r = run([...writeFixtures(warnings(2), 5), "--exact"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("lint: 2 warnings, 0 errors (ceiling 5)\n");
    expect(r.stderr).toContain("Set --max-warnings to 2");
  });

  it("without --exact still exits 0 below the ceiling", () => {
    const r = run(writeFixtures(warnings(2), 5));
    expect(r.status).toBe(0);
  });

  it("--exact exits 0 when warnings equal the ceiling", () => {
    const r = run([...writeFixtures(warnings(3), 3), "--exact"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("--exact exits 1 when warnings exceed the ceiling", () => {
    const r = run([...writeFixtures(warnings(4), 3), "--exact"]);
    expect(r.status).toBe(1);
  });

  it("exits 2 when package.json has no --max-warnings", () => {
    const r = run(writeFixtures(warnings(1), null));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("no --max-warnings");
  });
});
