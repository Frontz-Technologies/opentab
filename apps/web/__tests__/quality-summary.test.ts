import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// The quality-summary script prints the report-only ESLint and jscpd results
// as markdown for the pr-check job summary. It runs here as a child process
// on small fixture reports.
const root = path.resolve(__dirname, "../../..");
const script = path.join(root, "scripts/quality-summary.mjs");

function run(mode: "eslint" | "jscpd", input: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "quality-summary-"));
  try {
    if (mode === "jscpd") {
      const dir = path.join(tmp, "work-tmp", "jscpd");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "jscpd-report.json"), input, "utf8");
    }
    const result = spawnSync("node", [script, mode], {
      cwd: tmp,
      input: mode === "eslint" ? input : undefined,
      encoding: "utf8",
    });
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function eslintFile(
  filePath: string,
  messages: { ruleId: string | null; message: string; line: number }[],
) {
  return { filePath, messages };
}

function complexity(name: string, n: number, line = 1) {
  return {
    ruleId: "complexity",
    message: `Function '${name}' has a complexity of ${n}. Maximum allowed is 20.`,
    line,
  };
}

function clone(lines: number, a: string, b: string) {
  return {
    lines,
    firstFile: { name: a, start: 1 },
    secondFile: { name: b, start: 1 },
  };
}

function jscpdInput(duplicates: unknown[], percentage = 0) {
  return JSON.stringify({
    duplicates,
    statistics: { total: { clones: duplicates.length, percentage } },
  });
}

describe("quality-summary eslint", () => {
  it("groups by rule, lists the worst first and caps at 5 per rule", () => {
    const depth = {
      ruleId: "max-depth",
      message: "Blocks are nested too deeply (5). Maximum allowed is 4.",
      line: 10,
    };
    const files = [
      eslintFile(
        "C:\\x\\apps\\web\\lib\\a.ts",
        Array.from({ length: 7 }, (_, i) => complexity("f", 21 + i, i + 1)),
      ),
      eslintFile("C:\\x\\apps\\web\\lib\\b.ts", [
        depth,
        { ...depth, line: 20 },
      ]),
    ];
    const { status, stdout } = run("eslint", JSON.stringify(files));
    expect(status).toBe(0);
    expect(stdout).toContain("### Complexity and size: 9 findings");
    expect(stdout).toContain("complexity (7 findings)");
    expect(stdout).toContain("max-depth (2 findings)");

    const block = stdout
      .split("complexity (7 findings)")[1]
      .split("max-depth")[0];
    const rows = block.split("\n").filter((l) => l.includes(" | "));
    expect(rows).toHaveLength(5);
    expect(rows[0]).toContain("27 |");
    expect(rows[4]).toContain("23 |");
    expect(rows[0]).toContain("apps/web/lib/a.ts:7");
  });

  it("prints a no-findings summary for an empty report", () => {
    const { status, stdout } = run("eslint", "[]");
    expect(status).toBe(0);
    expect(stdout).toContain("0 findings");
  });

  it("exits non-zero with a readable error on invalid JSON", () => {
    const { status, stderr } = run("eslint", "not json");
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/^quality-summary: cannot read/);
  });

  it("reads the complexity value, not a digit in the function name", () => {
    const files = [
      eslintFile("C:\\x\\apps\\web\\lib\\a.ts", [complexity("step2", 24)]),
    ];
    const { status, stdout } = run("eslint", JSON.stringify(files));
    expect(status).toBe(0);
    expect(stdout).toContain("24 | apps/web/lib/a.ts:1");
  });

  it("groups a null ruleId as parse error", () => {
    const files = [
      eslintFile("C:\\x\\apps\\web\\lib\\a.ts", [
        { ruleId: null, message: "Parsing error: Unexpected token", line: 3 },
      ]),
    ];
    const { status, stdout } = run("eslint", JSON.stringify(files));
    expect(status).toBe(0);
    expect(stdout).toContain("parse error (1 findings)");
    expect(stdout).not.toContain("null");
  });
});

describe("quality-summary jscpd", () => {
  it("prints the clone count and the 20 biggest clones first", () => {
    const duplicates = Array.from({ length: 25 }, (_, i) =>
      clone(10 + i, "apps/web/lib/a.ts", "apps/web/lib/b.ts"),
    );
    const { status, stdout } = run("jscpd", jscpdInput(duplicates, 3.456));
    expect(status).toBe(0);
    expect(stdout).toContain("### Duplicated code: 25 clones, 3.5% of lines");
    const rows = stdout.split("\n").filter((l) => /^\d+ lines \|/.test(l));
    expect(rows).toHaveLength(20);
    expect(rows[0]).toMatch(/^34 lines/);
    expect(rows[19]).toMatch(/^15 lines/);
  });

  it("prints a no-findings summary when there are no clones", () => {
    const { status, stdout } = run("jscpd", jscpdInput([]));
    expect(status).toBe(0);
    expect(stdout).toContain("0 clones");
  });

  it("exits non-zero with a readable error on invalid JSON", () => {
    const { status, stderr } = run("jscpd", "not json");
    expect(status).not.toBe(0);
    expect(stderr).toMatch(/^quality-summary: cannot read/);
  });
});

describe("quality-summary paths", () => {
  it("prints repo-relative paths for both reports", () => {
    const eslintOut = run(
      "eslint",
      JSON.stringify([
        eslintFile("C:\\repo\\apps\\web\\app\\p.ts", [complexity("f", 21)]),
        eslintFile("/home/r/repo/apps/web/app/q.ts", [complexity("g", 22)]),
      ]),
    ).stdout;
    const jscpdOut = run(
      "jscpd",
      jscpdInput([
        clone(
          12,
          "C:\\repo\\apps\\web\\app\\p.ts",
          "/home/r/repo/apps/web/app/q.ts",
        ),
        clone(11, "apps/web/x.ts", "packages/db/src/y.ts"),
      ]),
    ).stdout;
    const paths = [
      ...eslintOut.matchAll(/\| (\S+):\d+/g),
      ...jscpdOut.matchAll(/(?:\| | = )(\S+):\d+/g),
    ].map((m) => m[1]);
    expect(paths.length).toBeGreaterThanOrEqual(6);
    for (const p of paths) expect(p).toMatch(/^(apps|packages)\//);
  });
});
