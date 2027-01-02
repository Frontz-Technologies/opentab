#!/usr/bin/env node
// Compares ESLint warnings of apps/web with its --max-warnings ceiling; --exact also fails below it. Options:
// --by-rule, --from <eslint-json>, --package <package.json>. Exit: 0 ok, 1 errors or ceiling, 2 tool error.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(`lint:count: ${msg}`);
  process.exit(2);
}

function summarize(results) {
  let warnings = 0;
  let errors = 0;
  const rules = new Map();
  for (const file of results) {
    for (const msg of file.messages) {
      if (msg.severity === 2) {
        errors++;
        continue;
      }
      if (msg.severity !== 1) continue;
      warnings++;
      const rule = msg.ruleId ?? "(no rule)";
      rules.set(rule, (rules.get(rule) ?? 0) + 1);
    }
  }
  return { warnings, errors, rules };
}

const args = process.argv.slice(2);
const flagValue = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? null : args[i + 1];
};
const showRules = args.includes("--by-rule");
const exact = args.includes("--exact");
const from = flagValue("--from");
const pkgPath =
  flagValue("--package") ?? resolve(ROOT, "apps/web/package.json");

const lintScript =
  JSON.parse(readFileSync(pkgPath, "utf8")).scripts?.lint ?? "";
const match = lintScript.match(/--max-warnings\s+(\d+)/);
if (!match) fail(`no --max-warnings in ${pkgPath}`);
const ceiling = Number(match[1]);

let raw;
if (from) {
  raw = readFileSync(from, "utf8");
} else {
  // Same cache as `pnpm lint`, so a run right after it does not lint again.
  const eslintArgs = [
    "eslint",
    ".",
    "-f",
    "json",
    "--cache",
    "--cache-strategy",
    "content",
    "--cache-location",
    "node_modules/.cache/eslint/.eslintcache",
  ];
  const r = spawnSync("npx", eslintArgs, {
    cwd: resolve(ROOT, "apps/web"),
    shell: process.platform === "win32",
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  raw = r.stdout;
  // ESLint exits 1 when it finds errors, so judge by the output, not the code.
  if (!raw?.trim()) fail(`ESLint produced no output.\n${r.stderr ?? ""}`);
}

let results;
try {
  results = JSON.parse(raw);
} catch {
  fail("ESLint output is not valid JSON.");
}

const { warnings, errors, rules } = summarize(results);
console.log(
  `lint: ${warnings} warnings, ${errors} errors (ceiling ${ceiling})`,
);
if (showRules) {
  const sorted = [...rules].sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  for (const [rule, count] of sorted) console.log(`  ${count} ${rule}`);
}
const tooFew = exact && warnings < ceiling;
if (tooFew) {
  console.error(
    `lint:count: warnings are below the ceiling. Set --max-warnings to ${warnings} in ${relative(ROOT, pkgPath).replace(/\\/g, "/")}.`,
  );
}
process.exitCode = errors > 0 || warnings > ceiling || tooFew ? 1 : 0;
