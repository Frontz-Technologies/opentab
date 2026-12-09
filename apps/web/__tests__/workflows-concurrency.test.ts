import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A cancelled run on a main commit shows as a red check there, and a cancelled
// merge-queue run removes a pull request from the queue. Only pull request
// runs may be cancelled by a newer push, and runs on main and in the queue
// must not share a concurrency group: a group keeps one pending run and
// cancels the older pending ones.
const root = path.resolve(__dirname, "../../..");
const workflowsDir = path.join(root, ".github/workflows");

const files = fs
  .readdirSync(workflowsDir)
  .filter((file) => file.endsWith(".yml"));

const read = (file: string) =>
  fs.readFileSync(path.join(workflowsDir, file), "utf8");

const hasTrigger = (source: string, name: string) =>
  new RegExp(`^ {2}${name}:`, "m").test(source);

describe("workflow concurrency", () => {
  it.each(files)("%s never cancels main or merge-queue runs", (file) => {
    const source = read(file);
    const cancel = source.match(/^ {2}cancel-in-progress: (.+)$/m)?.[1].trim();
    if (cancel === undefined || cancel === "false") return;

    const pullRequestOnly =
      cancel === "true" &&
      !["push", "merge_group", "schedule", "workflow_dispatch"].some((t) =>
        hasTrigger(source, t),
      );
    const onlyForPullRequests =
      cancel === "${{ github.event_name == 'pull_request' }}";
    expect(
      pullRequestOnly || onlyForPullRequests,
      `cancel-in-progress: ${cancel}`,
    ).toBe(true);
  });

  it.each(files)("%s does not group main or queue runs by ref", (file) => {
    const group = read(file).match(/^ {2}group: (.+)$/m)?.[1] ?? "";
    expect(group, "concurrency group").not.toContain("github.ref");
  });
});
