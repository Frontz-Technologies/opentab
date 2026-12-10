#!/usr/bin/env node
// Checks that a pull request description is ready for a maintainer: it targets
// the default branch, has an evidence table, a row for every criterion it
// names, and no relative image paths.
//
// In CI it reads the pull_request event at GITHUB_EVENT_PATH. Locally:
//   node scripts/pr-evidence.mjs --pr <number> [--repo <owner/name>]
//   node scripts/pr-evidence.mjs --body-file <file> --base <branch>
// Environment: DEFAULT_BRANCH (default "main").
//
// Exit codes: 0 ok, 1 problems found, 2 tool error.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkPrEvidence } from "./pr-evidence-lib.mjs";

function arg(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

function load() {
  const pr = arg("--pr");
  if (pr) {
    const repo = arg("--repo");
    const args = ["pr", "view", pr, "--json", "body,baseRefName"];
    if (repo) args.push("--repo", repo);
    const data = JSON.parse(execFileSync("gh", args, { encoding: "utf8" }));
    return { body: data.body, base: data.baseRefName };
  }
  const file = arg("--body-file");
  if (file)
    return { body: readFileSync(file, "utf8"), base: arg("--base") ?? "main" };
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath)
    throw new Error("Give --pr, --body-file, or run it from GitHub Actions.");
  const { pull_request: pull } = JSON.parse(readFileSync(eventPath, "utf8"));
  if (!pull) throw new Error("The event has no pull_request.");
  return { body: pull.body, base: pull.base.ref };
}

try {
  const problems = checkPrEvidence({
    ...load(),
    defaultBranch: process.env.DEFAULT_BRANCH || "main",
  });
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length === 0) console.log("Evidence check passed.");
  process.exit(problems.length === 0 ? 0 : 1);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
