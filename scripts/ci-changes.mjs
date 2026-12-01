#!/usr/bin/env node
// Decides whether a pull request changes code that the heavy CI jobs must run
// for. Prints `code=true|false` (to $GITHUB_OUTPUT in CI, else to stdout).
//
// Usage: node scripts/ci-changes.mjs <base-ref-or-sha>
//
// Code counts as changed when either:
//   1. turbo reports an affected workspace package (`turbo ls --affected`), or
//   2. a file that CI depends on but that sits outside every package changed
//      (see ROOT_PATHS below). Turbo ignores most of these, so docs-only
//      pull requests skip the heavy jobs while these still run them.
// On any error it prints code=true, so a broken detector never skips CI.
// Needs a checkout with enough history to diff against the base (fetch-depth: 0).

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const ROOT_PATHS = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /^turbo\.json$/,
  /^\.nvmrc$/,
  /^playwright\.config\.ts$/,
  /^knip\.json$/,
  /^\.jscpd\.json$/,
  /^\.github\//,
  /^scripts\//,
  /^e2e\//,
];

const base = process.argv[2];

const run = (cmd, args, env = {}) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "inherit"],
  });

// Fail safe: any error means "run the heavy jobs". A skipped required check
// counts as passed, so a broken detector must never skip them.
let code;
try {
  if (!base) throw new Error("no base ref or sha given");
  const affected = JSON.parse(
    run("pnpm", ["exec", "turbo", "ls", "--affected", "--output=json"], {
      TURBO_SCM_BASE: base,
    }),
  ).packages.items.map((p) => p.name);

  const rootChanged = run("git", ["diff", "--name-only", base, "HEAD"])
    .split("\n")
    .filter((f) => ROOT_PATHS.some((re) => re.test(f)));

  code = affected.length > 0 || rootChanged.length > 0;
  console.error(`affected packages: ${affected.join(", ") || "none"}`);
  console.error(`changed root files: ${rootChanged.join(", ") || "none"}`);
} catch (err) {
  console.error(`detection failed, running everything: ${err.message}`);
  code = true;
}
console.error(`code=${code}`);

const line = `code=${code}\n`;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, line);
else process.stdout.write(line);
