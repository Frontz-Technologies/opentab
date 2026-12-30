import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

type Finding = { ruleId: string | null; line: number; message: string };
type Failure = {
  path: string;
  was: number;
  now: number;
  isNew: boolean;
  newFindings: Finding[];
};
let mod: {
  parseNameStatus(o: string): { path: string; basePath: string | null }[];
  decide(
    files: { path: string; base: Finding[] | null; head: Finding[] }[],
  ): Failure[];
  formatFailures(f: Failure[]): string;
};
beforeAll(async () => {
  mod = await import(
    pathToFileURL(path.resolve(__dirname, "../../../scripts/quality-gate.mjs"))
      .href
  );
});

const f = (rule: string | null, line = 1): Finding => ({
  ruleId: rule,
  line,
  message: "msg",
});

describe("parseNameStatus", () => {
  it("parses added, modified and renamed files", () => {
    expect(
      mod.parseNameStatus("A\ta.ts\nM\tb.ts\nR087\told.ts\tnew.ts\n"),
    ).toEqual([
      { path: "a.ts", basePath: null },
      { path: "b.ts", basePath: "b.ts" },
      { path: "new.ts", basePath: "old.ts" },
    ]);
  });

  it("returns nothing for empty output", () => {
    expect(mod.parseNameStatus("")).toEqual([]);
  });
});

describe("decide", () => {
  it("passes when the count is unchanged", () => {
    expect(
      mod.decide([{ path: "a.ts", base: [f("r")], head: [f("r")] }]),
    ).toEqual([]);
  });

  it("passes when the count went down", () => {
    expect(
      mod.decide([{ path: "a.ts", base: [f("r"), f("r")], head: [f("r")] }]),
    ).toEqual([]);
  });

  it("fails when a modified file gets more findings", () => {
    const res = mod.decide([
      { path: "a.ts", base: [f("r")], head: [f("r"), f("r")] },
    ]);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      path: "a.ts",
      was: 1,
      now: 2,
      isNew: false,
    });
  });

  it("passes a new file without findings", () => {
    expect(mod.decide([{ path: "a.ts", base: null, head: [] }])).toEqual([]);
  });

  it("fails a new file with a finding", () => {
    const res = mod.decide([{ path: "a.ts", base: null, head: [f("r")] }]);
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ path: "a.ts", was: 0, now: 1, isNew: true });
  });

  it("lists only the findings of the rule that got worse", () => {
    const base = [f("complexity"), f("max-depth")];
    const head = [f("complexity"), f("complexity"), f("max-depth")];
    const res = mod.decide([{ path: "a.ts", base, head }]);
    expect(res[0].newFindings).toHaveLength(2);
    expect(res[0].newFindings.every((x) => x.ruleId === "complexity")).toBe(
      true,
    );
  });

  it("counts a finding without a rule id as a parse error", () => {
    const res = mod.decide([
      { path: "a.ts", base: [f(null)], head: [f(null), f(null)] },
    ]);
    expect(res).toHaveLength(1);
    expect(res[0].newFindings).toHaveLength(2);
  });

  it("returns nothing for no changed files", () => {
    expect(mod.decide([])).toEqual([]);
  });
});

describe("formatFailures", () => {
  it("names a new file and its findings", () => {
    const out = mod.formatFailures([
      {
        path: "a.ts",
        was: 0,
        now: 1,
        isNew: true,
        newFindings: [{ ruleId: "complexity", line: 3, message: "msg" }],
      },
    ]);
    expect(out).toContain("new file with 1 finding(s), must have none");
    expect(out).toContain("line 3: complexity: msg");
  });

  it("shows the before and after count of a modified file", () => {
    const out = mod.formatFailures([
      { path: "a.ts", was: 1, now: 2, isNew: false, newFindings: [f("r")] },
    ]);
    expect(out).toContain("findings went from 1 to 2");
  });
});
