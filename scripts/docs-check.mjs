#!/usr/bin/env node
// Checks that the pnpm scripts, environment variables and routes named in the
// docs exist in the code. Reads docs/*.md, README.md, CONTRIBUTING.md and
// AGENTS.md, prints a table (Doc | Name | Kind | Found) and exits 1 on a miss.
//
//   node scripts/docs-check.mjs
//
// Exit codes: 0 ok, 1 misses found.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { extractNames, routeMatches } from "./docs-check-lib.mjs";

// Names the docs use that are not in the code. Every entry needs a reason.
const ALLOWLIST = new Map([
  [
    "ARCHITECTURE.md:ENCRYPTION_KEY_NEW",
    "placeholder in the key rotation steps",
  ],
]);

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

const docs = [
  ...readdirSync("docs")
    .filter((f) => f.endsWith(".md"))
    .map((f) => `docs/${f}`),
  "README.md",
  "CONTRIBUTING.md",
  "AGENTS.md",
];

// Every package script, from the root and each workspace package.
const scripts = new Set();
for (const file of git("ls-files", "package.json", "**/package.json")
  .split("\n")
  .filter(Boolean)) {
  for (const name of Object.keys(
    JSON.parse(readFileSync(file, "utf8")).scripts ?? {},
  ))
    scripts.add(name);
}

// Env var names that appear anywhere outside markdown files.
const envTokens = new Set(
  git(
    "grep",
    "-ohIE",
    "\\b[A-Z][A-Z0-9]*(_[A-Z0-9]+)+\\b",
    "--",
    ".",
    ":!*.md",
    ":!pnpm-lock.yaml",
  )
    .split("\n")
    .filter(Boolean),
);

const routeFiles = git("ls-files", "apps/web/app").split("\n").filter(Boolean);

const rows = [];
for (const doc of docs) {
  const names = extractNames(readFileSync(doc, "utf8"));
  const checks = [
    ["command", names.commands, (n) => scripts.has(n)],
    ["env", names.envVars, (n) => envTokens.has(n)],
    ["route", names.routes, (n) => routeMatches(n, routeFiles)],
  ];
  for (const [kind, list, found] of checks) {
    for (const name of list) {
      const key = `${doc.split("/").pop()}:${name}`;
      rows.push({ doc, name, kind, found: found(name) || ALLOWLIST.has(key) });
    }
  }
}

console.log("| Doc | Name | Kind | Found |\n| --- | --- | --- | --- |");
for (const r of rows)
  console.log(
    `| ${r.doc} | \`${r.name}\` | ${r.kind} | ${r.found ? "yes" : "NO"} |`,
  );

const missing = rows.filter((r) => !r.found);
if (missing.length > 0) {
  console.error(`\n${missing.length} name(s) in the docs are not in the code.`);
  process.exit(1);
}
console.log(`\n${rows.length} names checked, none missing.`);
