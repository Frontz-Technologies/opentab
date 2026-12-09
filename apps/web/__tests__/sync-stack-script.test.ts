import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/sync-stack.sh runs `gh pr update-branch` for each pull request, in
// the order given, and waits until GitHub has applied it. A fake `gh` first
// on PATH records its calls. FAKE_GH_FAIL makes the update of one pull
// request fail. FAKE_GH_BEHIND is how many compare calls say "still behind"
// before the branch catches up.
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
      'case "$1 $2" in',
      '  "pr update-branch") [ "$3" = "${FAKE_GH_FAIL:-none}" ] && exit 1; exit 0 ;;',
      '  "pr view") echo "main stack-branch-$3"; exit 0 ;;',
      '  "api "*)',
      '    n=$(cat "$FAKE_GH_LOG.n" 2>/dev/null || echo 0)',
      '    echo $((n + 1)) > "$FAKE_GH_LOG.n"',
      '    if [ "$n" -lt "${FAKE_GH_BEHIND:-0}" ]; then echo 3; else echo 0; fi',
      "    exit 0 ;;",
      "esac",
      "exit 1",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function run(
  args: string[],
  extraEnv: Record<string, string> = {},
): { status: number | null; stderr: string; calls: string[] } {
  const log = path.join(dir, "calls.log");
  // Windows names the variable `Path`; reuse that key so PATH exists once.
  const pathKey =
    Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const result = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      [pathKey]: `${dir}${path.delimiter}${process.env[pathKey]}`,
      FAKE_GH_LOG: log,
      SYNC_STACK_WAIT: "0",
      SYNC_STACK_TRIES: "5",
      ...extraEnv,
    },
  });
  const calls = fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").trim().split("\n")
    : [];
  return { status: result.status, stderr: result.stderr, calls };
}

const updates = (calls: string[]) =>
  calls.filter((c) => c.startsWith("pr update-branch"));

describe("scripts/sync-stack.sh", () => {
  it("updates the pull requests bottom first, as merges", () => {
    const result = run(["11", "12", "13"]);
    expect(result.status).toBe(0);
    expect(updates(result.calls)).toEqual([
      "pr update-branch 11",
      "pr update-branch 12",
      "pr update-branch 13",
    ]);
  });

  it("never asks for a rebase", () => {
    const result = run(["11", "12"]);
    expect(result.calls.join("\n")).not.toContain("rebase");
  });

  it("waits until a pull request has caught up before it updates the next", () => {
    const result = run(["11", "12"], { FAKE_GH_BEHIND: "2" });
    expect(result.status).toBe(0);
    const compares = result.calls
      .map((c, i) => (c.startsWith("api ") ? i : -1))
      .filter((i) => i >= 0);
    const second = result.calls.indexOf("pr update-branch 12");
    // Three compare calls for #11 (behind, behind, caught up) come before #12.
    expect(compares.filter((i) => i < second)).toHaveLength(3);
  });

  it("stops and names the pull request when it does not catch up", () => {
    const result = run(["11", "12"], { FAKE_GH_BEHIND: "99" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Stopped at #11");
    expect(updates(result.calls)).toEqual(["pr update-branch 11"]);
  });

  it("stops at the first failure and names that pull request", () => {
    const result = run(["11", "12", "13"], { FAKE_GH_FAIL: "12" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Stopped at #12");
    expect(updates(result.calls)).toEqual([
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
