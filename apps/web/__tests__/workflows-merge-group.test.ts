import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// With a merge queue, a check from a workflow that has no `merge_group`
// trigger never reports on the queue's commit, and the queue stalls. Every
// workflow that runs on pull requests listens to the queue too, unless it is
// listed here with a reason.
const root = path.resolve(__dirname, "../../..");
const workflowsDir = path.join(root, ".github/workflows");

const NOT_IN_QUEUE = new Map<string, string>([
  [
    "pr-size.yml",
    "reads the pull request's labels and base branch, which a queue run lacks",
  ],
  [
    "backup-recovery.yml",
    "filters by paths, which merge_group does not support, and runs a long Docker test",
  ],
]);

const runsOnPullRequests = (source: string) =>
  /^ {2}pull_request:/m.test(source);
const runsInMergeQueue = (source: string) => /^ {2}merge_group:/m.test(source);

describe("workflows and the merge queue", () => {
  const files = fs
    .readdirSync(workflowsDir)
    .filter((file) => file.endsWith(".yml"))
    .filter((file) =>
      runsOnPullRequests(
        fs.readFileSync(path.join(workflowsDir, file), "utf8"),
      ),
    );

  it("finds the workflows that run on pull requests", () => {
    expect(files).toContain("pr-check.yml");
  });

  it.each(files.filter((file) => !NOT_IN_QUEUE.has(file)))(
    "%s has a merge_group trigger",
    (file) => {
      const source = fs.readFileSync(path.join(workflowsDir, file), "utf8");
      expect(runsInMergeQueue(source)).toBe(true);
    },
  );

  it.each([...NOT_IN_QUEUE.keys()])("%s is exempt and still exists", (file) => {
    expect(fs.existsSync(path.join(workflowsDir, file))).toBe(true);
  });
});
