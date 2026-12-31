#!/usr/bin/env node
// Checks that a pull request description is ready for a maintainer: it targets
// the default branch, has an evidence table, a row for every criterion it
// names, no relative image paths, and no picture of an earlier version of the
// description is gone (read from the edit history; a history that cannot be read
// fails in CI and only warns locally).
//
// In CI it reads the pull_request event at GITHUB_EVENT_PATH. Locally:
//   node scripts/pr-evidence.mjs --pr <number> [--repo <owner/name>]
//   node scripts/pr-evidence.mjs --body-file <file> --base <branch>
// Environment: DEFAULT_BRANCH (default "main").
//
// Exit codes: 0 ok, 1 problems found, 2 tool error.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkLostPictures, checkPrEvidence } from "./pr-evidence-lib.mjs";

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
    return { body: data.body, base: data.baseRefName, number: pr, repo };
  }
  const file = arg("--body-file");
  if (file)
    return { body: readFileSync(file, "utf8"), base: arg("--base") ?? "main" };
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath)
    throw new Error("Give --pr, --body-file, or run it from GitHub Actions.");
  const { pull_request: pull } = JSON.parse(readFileSync(eventPath, "utf8"));
  if (!pull) throw new Error("The event has no pull_request.");
  return {
    body: pull.body,
    base: pull.base.ref,
    number: pull.number,
    repo: process.env.GITHUB_REPOSITORY,
  };
}

const HISTORY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      body
      userContentEdits(first: 100) { nodes { diff } }
      comments(last: 100) { nodes { body } }
      reviews(last: 100) { nodes { body } }
    }
  }
}`;

// `diff` holds the whole text of that version. The description, its earlier
// versions and the comments are read in one call, so they belong together.
// A history that cannot be read fails in CI, so the check is never off unseen.
function lostPictures({ number, repo }) {
  if (!number) return [];
  // gh fills {owner} and {repo} from the checkout.
  const [owner, name] = repo ? repo.split("/") : ["{owner}", "{repo}"];
  let pull;
  try {
    const out = execFileSync(
      "gh",
      // prettier-ignore
      ["api", "graphql", "-f", `query=${HISTORY}`, "-F", `owner=${owner}`, "-F", `name=${name}`, "-F", `number=${number}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    pull = JSON.parse(out).data.repository.pullRequest;
  } catch (error) {
    const reason = `Lost pictures not checked, no edit history: ${String(error.stderr || error.message).trim()}`;
    if (process.env.GITHUB_ACTIONS) return [reason];
    console.warn(reason);
    return [];
  }
  const earlier = pull.userContentEdits.nodes.flatMap((n) => n.diff ?? []);
  console.log(`Earlier versions of the description read: ${earlier.length}.`);
  return checkLostPictures({
    body: pull.body,
    earlier,
    comments: [...pull.comments.nodes, ...pull.reviews.nodes].map(
      (n) => n.body,
    ),
  });
}

try {
  const pull = load();
  const problems = [
    ...checkPrEvidence({
      ...pull,
      defaultBranch: process.env.DEFAULT_BRANCH || "main",
    }),
    ...lostPictures(pull),
  ];
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length === 0) console.log("Evidence check passed.");
  process.exit(problems.length === 0 ? 0 : 1);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}
