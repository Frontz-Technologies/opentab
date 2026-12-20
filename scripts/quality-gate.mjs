#!/usr/bin/env node
// Blocking complexity and size gate for the files a pull request changes.
//
// Usage: node scripts/quality-gate.mjs [--base <ref>]   (default origin/main)
//
// Lints every changed file under apps/web with the rules of
// apps/web/eslint.quality.config.mjs, and every changed file of a country
// package (packages/country-*) with that package's own eslint.config.mjs
// (its own file globs and ignores apply), at
// HEAD and, for modified or renamed files, at the merge base. Fails when a
// file has more findings than before, or a new file has any. Untouched files
// and the report-only summary (scripts/quality-summary.mjs) are not affected.
//
// Exit codes: 0 ok, 1 a file got worse, 2 tool error.

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = "apps/web/";
const PACKAGE = /^packages\/country-[^/]+\//;

// `git diff --name-status -M` lines: "A\tpath", "M\tpath", "R087\told\tnew".
export function parseNameStatus(output) {
  const entries = [];
  for (const line of output.split("\n")) {
    const [status, a, b] = line.split("\t");
    if (!status) continue;
    if (status[0] === "R") entries.push({ path: b, basePath: a });
    else if (status[0] === "A") entries.push({ path: a, basePath: null });
    else if (status[0] === "M") entries.push({ path: a, basePath: a });
  }
  return entries;
}

function countByRule(findings) {
  const counts = new Map();
  for (const f of findings) {
    const rule = f.ruleId ?? "parse error";
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
  }
  return counts;
}

// files: [{ path, base: Finding[] | null (null = new file), head: Finding[] }]
// Returns one failure per file whose finding count went up, with the head
// findings of the rules that got worse.
export function decide(files) {
  const failures = [];
  for (const { path, base, head } of files) {
    const was = base ? base.length : 0;
    if (head.length <= was) continue;
    const before = countByRule(base ?? []);
    const after = countByRule(head);
    const worse = new Set(
      [...after]
        .filter(([rule, n]) => n > (before.get(rule) ?? 0))
        .map(([r]) => r),
    );
    failures.push({
      path,
      was,
      now: head.length,
      isNew: base === null,
      newFindings: head.filter((f) => worse.has(f.ruleId ?? "parse error")),
    });
  }
  return failures;
}

export function formatFailures(failures) {
  const lines = [];
  for (const f of failures) {
    lines.push(
      f.isNew
        ? `${f.path}: new file with ${f.now} finding(s), must have none`
        : `${f.path}: findings went from ${f.was} to ${f.now}`,
    );
    for (const m of f.newFindings) {
      lines.push(
        `  line ${m.line}: ${m.ruleId ?? "parse error"}: ${m.message}`,
      );
    }
  }
  return lines.join("\n");
}

function git(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--base");
  const baseRef = i < 0 ? "origin/main" : args[i + 1];

  const mergeBase = git(["merge-base", baseRef, "HEAD"]).trim();
  const changed = parseNameStatus(
    git([
      "diff",
      "--name-status",
      "-M",
      "--diff-filter=AMR",
      `${mergeBase}...HEAD`,
    ]),
  ).filter((e) => e.path.startsWith(WEB) || PACKAGE.test(e.path));

  const linters = new Map();
  // One ESLint per workspace: the web app with its quality config, a country
  // package with its own config (found from its folder).
  const linterFor = (path) => {
    const dir = path.startsWith(WEB) ? WEB : PACKAGE.exec(path)[0];
    if (!linters.has(dir)) {
      const cwd = resolve(ROOT, dir);
      const { ESLint } = createRequire(resolve(cwd, "package.json"))("eslint");
      linters.set(
        dir,
        new ESLint({
          cwd,
          ...(dir === WEB && {
            overrideConfigFile: resolve(cwd, "eslint.quality.config.mjs"),
          }),
        }),
      );
    }
    return linters.get(dir);
  };

  const files = [];
  for (const e of changed) {
    const filePath = resolve(ROOT, e.path);
    const eslint = linterFor(e.path);
    // No config for the path means it is outside the quality globs or ignored.
    if (
      (await eslint.isPathIgnored(filePath)) ||
      !(await eslint.calculateConfigForFile(filePath))
    )
      continue;
    const lint = async (code) =>
      (await eslint.lintText(code, { filePath }))[0]?.messages ?? [];
    files.push({
      path: e.path,
      head: await lint(git(["show", `HEAD:${e.path}`])),
      base: e.basePath
        ? await lint(git(["show", `${mergeBase}:${e.basePath}`]))
        : null,
    });
  }

  const failures = decide(files);
  console.log(
    `quality gate: ${files.length} changed file(s) checked against ${mergeBase.slice(0, 9)}`,
  );
  if (failures.length > 0) {
    console.error(
      `${formatFailures(failures)}\nA changed file must not get more complex, longer or deeper. Split or simplify it.`,
    );
    process.exitCode = 1;
  }
}

// Run only as a script, not when the tests import the functions above.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error(`quality-gate: ${err.message}`);
    process.exit(2);
  });
}
