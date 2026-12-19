import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/pr-size.sh counts only what a branch adds to the base, also when the
// branch shares two merge bases with it (a stacked branch that merged its base).
const script = path.resolve(__dirname, "../../../scripts/pr-size.sh");

let dir: string;
let repo: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-size-"));
  repo = path.join(dir, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  const config = path.join(dir, "gitconfig");
  fs.writeFileSync(config, "");
  env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  git("init", "-q", "-b", "main");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]): string {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", env });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

function addFile(name: string, lines: number): void {
  const body = Array.from(
    { length: lines },
    (_, i) => `export const a${i} = ${i};`,
  ).join("\n");
  fs.writeFileSync(path.join(repo, "src", name), `${body}\n`);
  git("add", "-A");
  git("commit", "-q", "-m", name);
}

function count(base: string): number {
  const result = spawnSync("bash", [script, base], {
    cwd: repo,
    encoding: "utf8",
    env,
  });
  const match = /: (\d+) \(limit/.exec(result.stdout);
  if (!match)
    throw new Error(`no count in output: ${result.stdout}${result.stderr}`);
  return Number(match[1]);
}

describe("scripts/pr-size.sh", () => {
  it("counts only the branch's own lines when it has two merge bases with the base", () => {
    addFile("base.ts", 1);
    git("switch", "-q", "-c", "feat");
    addFile("feat.ts", 5);
    git("switch", "-q", "main");
    addFile("main1.ts", 10);
    git("merge", "-q", "--no-edit", "feat");
    git("switch", "-q", "feat");
    git("merge", "-q", "--no-edit", "main~1");
    addFile("more.ts", 3);
    git("switch", "-q", "main");
    addFile("main3.ts", 20);
    git("switch", "-q", "feat");

    const bases = git("merge-base", "--all", "main", "HEAD")
      .split("\n")
      .filter((line) => line.trim() !== "");
    expect(bases).toHaveLength(2);
    expect(count("main")).toBe(3);
  });

  it("counts a branch with one merge base as before", () => {
    addFile("base.ts", 1);
    git("switch", "-q", "-c", "feat");
    addFile("feat.ts", 4);
    git("switch", "-q", "main");
    addFile("main1.ts", 6);
    git("switch", "-q", "feat");

    expect(count("main")).toBe(4);
  });
});
