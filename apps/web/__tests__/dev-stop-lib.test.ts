import { describe, expect, it } from "vitest";
import { findDevPids, parsePs } from "../../../scripts/dev-stop-lib.mjs";

// The pure matching behind scripts/dev-stop.mjs. Nothing here lists or
// kills a process.

const repo = "/Users/j/opentab-app";
const nextBin = "node_modules/.pnpm/next@15/node_modules/next/dist/bin/next";

describe("findDevPids", () => {
  it("matches next dev, next start and the worker of this checkout", () => {
    const procs = [
      { pid: 1, args: `node ${repo}/${nextBin} dev` },
      {
        pid: 2,
        args: `node ${repo}/node_modules/tsx/dist/cli.mjs ./worker.ts`,
      },
      { pid: 3, args: `node ${repo}/${nextBin} start` },
    ];
    expect(findDevPids(procs, repo)).toEqual([1, 2, 3]);
  });

  it("skips a sibling checkout that shares the path prefix", () => {
    const procs = [{ pid: 10, args: `node ${repo}-other/${nextBin} dev` }];
    expect(findDevPids(procs, repo)).toEqual([]);
  });

  it("matches the Next and worker script paths used by pnpm shims", () => {
    const bin = `${repo}/apps/web/node_modules/.bin/..`;
    const procs = [
      { pid: 4, args: `node ${bin}/next/dist/bin/next dev` },
      { pid: 5, args: `node ${bin}/tsx/dist/cli.mjs ./worker.ts` },
    ];
    expect(findDevPids(procs, repo)).toEqual([4, 5]);
  });

  it("skips a worktree nested under this checkout", () => {
    const procs = [
      { pid: 11, args: `node ${repo}/.claude/worktrees/x/${nextBin} dev` },
    ];
    expect(findDevPids(procs, repo)).toEqual([]);
  });

  it("skips unrelated processes and non-dev processes of this checkout", () => {
    const procs = [
      { pid: 20, args: "/System/Library/mdworker_shared -s mdworker" },
      { pid: 21, args: `node ${repo}/node_modules/.bin/eslint .` },
      { pid: 22, args: `node ${repo}/${nextBin} build` },
      { pid: 23, args: `grep "next dev" ${repo}` },
      { pid: 24, args: `/bin/bash -c 'node ${repo}/${nextBin} dev'` },
      {
        pid: 25,
        args: `node ${repo}/scripts/inspect.mjs ${repo}/${nextBin} dev`,
      },
      { pid: 26, args: `node ${repo}/scripts/inspect.mjs ${repo}/worker.ts` },
    ];
    expect(findDevPids(procs, repo)).toEqual([]);
  });

  it("matches an absolute Node binary and a quoted web package script path", () => {
    const checkout = "C:\\Dev\\OpenTab App";
    const procs = [
      {
        pid: 31,
        args: `"C:\\Program Files\\nodejs\\node.exe" "${checkout}\\apps\\web\\node_modules\\next\\dist\\bin\\next" dev`,
      },
    ];
    expect(findDevPids(procs, checkout)).toEqual([31]);
  });

  it("handles Windows paths with other case and backslashes", () => {
    const procs = [
      {
        pid: 30,
        args: "node C:\\dev\\opentab-app\\node_modules\\next\\dist\\bin\\next dev",
      },
    ];
    expect(findDevPids(procs, "C:\\Dev\\opentab-app")).toEqual([30]);
  });

  it("never returns skipPids", () => {
    const procs = [
      { pid: 1, args: `node ${repo}/${nextBin} dev` },
      {
        pid: 2,
        args: `node ${repo}/node_modules/tsx/dist/cli.mjs ./worker.ts`,
      },
    ];
    expect(findDevPids(procs, repo, [1])).toEqual([2]);
  });
});

describe("parsePs", () => {
  it("parses pid and args lines", () => {
    expect(parsePs("  12 node a b\n 345 /bin/sh -c x\n")).toEqual([
      { pid: 12, args: "node a b" },
      { pid: 345, args: "/bin/sh -c x" },
    ]);
  });

  it("ignores header and blank lines", () => {
    expect(parsePs("  PID ARGS\n\n  12 node a b\n\n")).toEqual([
      { pid: 12, args: "node a b" },
    ]);
  });
});
