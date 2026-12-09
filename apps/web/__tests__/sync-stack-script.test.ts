import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/sync-stack.sh runs `gh pr update-branch` for each pull request, in
// the order given. A fake `gh` first on PATH records its calls and can fail
// for one pull request.
const script = path.resolve(__dirname, "../../../scripts/sync-stack.sh");

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-stack-"));
  const fakeGh = path.join(dir, "gh");
  fs.writeFileSync(
    fakeGh,
    [
      "#!/usr/bin/env bash",
      'echo "$@" >> "$FAKE_GH_LOG"',
      '[ "${3:-}" = "${FAKE_GH_FAIL:-none}" ] && exit 1',
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function run(args: string[], failOn?: string) {
  const log = path.join(dir, "calls.log");
  // Windows names the variable `Path`; a second `PATH` key would be ignored.
  const pathKey =
    Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      [pathKey]: `${dir}${path.delimiter}${process.env[pathKey]}`,
      FAKE_GH_LOG: log,
      ...(failOn ? { FAKE_GH_FAIL: failOn } : {}),
    },
  });
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").trim().split("\n")
    : [];
  return { ...result, calls };
}

describe("scripts/sync-stack.sh", () => {
  it("updates the pull requests bottom first, as merges", () => {
    const result = run(["11", "12", "13"]);
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      "pr update-branch 11",
      "pr update-branch 12",
      "pr update-branch 13",
    ]);
  });

  it("never asks for a rebase", () => {
    const result = run(["11", "12"]);
    expect(result.calls.join("\n")).not.toContain("rebase");
  });

  it("stops at the first failure and names that pull request", () => {
    const result = run(["11", "12", "13"], "12");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Stopped at #12");
    expect(result.calls).toEqual([
      "pr update-branch 11",
      "pr update-branch 12",
    ]);
  });

  it("rejects input that is not a pull request number before running anything", () => {
    const result = run(["11", "feature/x"]);
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });

  it("needs at least one pull request", () => {
    const result = run([]);
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });
});
