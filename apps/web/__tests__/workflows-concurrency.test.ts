import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Only pull request runs may be cancelled by a newer push: a cancelled run
// shows red on main and drops a pull request from the merge queue. Runs on main
// and in the queue also need a group each, since a shared group keeps only the
// newest pending run and cancels the rest.
const root = path.resolve(__dirname, "../../..");
const workflowsDir = path.join(root, ".github/workflows");

const files = fs
  .readdirSync(workflowsDir)
  .filter((file) => file.endsWith(".yml"));

const read = (file: string) =>
  fs.readFileSync(path.join(workflowsDir, file), "utf8");

// deploy.yml and release.yml share one fixed group on purpose: one run at a
// time, and a dropped pending run is fine because the newer run works on the
// latest main.
const FIXED_GROUP_ON_MAIN = new Set(["deploy.yml", "release.yml"]);

const CANCEL_ONLY_FOR_PULL_REQUESTS =
  "${{ github.event_name == 'pull_request' }}";

const cancelOf = (source: string) =>
  source.match(/^ {2}cancel-in-progress: (.+)$/m)?.[1].trim();
const groupOf = (source: string) => source.match(/^ {2}group: (.+)$/m)?.[1];

const triggersOf = (source: string) => {
  const block = source.match(/^on:\n((?: {2}.*\n|\n)+)/m)?.[1] ?? "";
  return [...block.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
};

describe("workflow concurrency", () => {
  it.each(["pr-check.yml", "e2e.yml"])(
    "%s has the concurrency block the guards read",
    (file) => {
      const source = read(file);
      expect(cancelOf(source)).toBe(CANCEL_ONLY_FOR_PULL_REQUESTS);
      expect(groupOf(source)).toBeDefined();
    },
  );

  it.each(files)(
    "%s cancels in-progress runs only for pull requests",
    (file) => {
      const source = read(file);
      const cancel = cancelOf(source);
      if (cancel === undefined || cancel === "false") return;

      const triggersOnlyOnPullRequests =
        cancel === "true" && triggersOf(source).join() === "pull_request";
      const cancelLimitedToPullRequests =
        cancel === CANCEL_ONLY_FOR_PULL_REQUESTS;
      expect(
        triggersOnlyOnPullRequests || cancelLimitedToPullRequests,
        `cancel-in-progress: ${cancel}`,
      ).toBe(true);
    },
  );

  it.each(files.filter((file) => !FIXED_GROUP_ON_MAIN.has(file)))(
    "%s gives each main and merge-queue run its own concurrency group",
    (file) => {
      const source = read(file);
      const group = groupOf(source);
      if (group === undefined || triggersOf(source).join() === "pull_request")
        return;
      expect(group, "concurrency group").toContain("github.run_id");
    },
  );
});
