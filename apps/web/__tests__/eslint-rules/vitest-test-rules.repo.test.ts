// Rules that stop a test which can never fail (packages/eslint.vitest.mjs).
// Each rule: a bad test is reported, a good one is not.
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ESLint } from "eslint";

const root = path.resolve(__dirname, "../..");

// One instance: each ESLint loads the whole flat config, which is slow.
let eslint: ESLint;

beforeAll(async () => {
  eslint = new ESLint({ cwd: root });
  await eslint.lintText("export {};\n", {
    filePath: path.join(root, "__tests__/x.test.ts"),
  });
}, 60_000);

/** Rule ids that the test-file rules report for `body` placed in a test. */
async function reported(source: string) {
  const [result] = await eslint.lintText(source, {
    filePath: path.join(root, "__tests__/fixture.test.ts"),
  });
  return result.messages
    .map((m) => m.ruleId)
    .filter((id) => /^(vitest|opentab-tests)\//.test(id ?? ""));
}

const inTest = (body: string) =>
  `import { it, expect, vi } from "vitest";\nconst f = async () => 1;\nit("x", async () => {\n${body}\n});\n`;

const cases: {
  rule: string;
  bad: string;
  good: string;
}[] = [
  {
    rule: "vitest/expect-expect",
    bad: inTest("await f();"),
    good: inTest("expect(await f()).toBe(1);"),
  },
  {
    rule: "vitest/expect-expect",
    bad: inTest("await f();"),
    // Our own helpers are named expect<Name>; expect.unreachable counts too.
    good: `${inTest("await expectOne(f());")}function expectOne(p: Promise<number>) { return expect(p).resolves.toBe(1); }`,
  },
  {
    rule: "vitest/expect-expect",
    bad: `import { it } from "vitest";\nit("guard", () => {\n  throw new Error("x");\n});\n`,
    good: `import { it, expect } from "vitest";\nit("guard", () => {\n  expect.unreachable("x");\n});\n`,
  },
  {
    rule: "vitest/valid-expect",
    bad: inTest("expect(f()).resolves.toBe(1);"),
    good: inTest("await expect(f()).resolves.toBe(1);"),
  },
  {
    rule: "vitest/valid-expect",
    bad: inTest('expect(await f(), "one", "extra").toBe(1);'),
    // A message as the second argument is allowed.
    good: inTest('expect(await f(), "it is one").toBe(1);'),
  },
  {
    rule: "opentab-tests/no-skippable-expect",
    bad: inTest("const r = await f();\nif (r > 5) expect(r).toBe(6);"),
    good: inTest(
      "const r = await f();\nexpect(r).toBeGreaterThan(0);\nif (r > 0) expect(r).toBe(1);",
    ),
  },
  {
    rule: "opentab-tests/no-skippable-expect",
    bad: inTest(
      "try {\n  await f();\n} catch (e) {\n  expect(e).toBeInstanceOf(Error);\n}",
    ),
    good: inTest(
      "try {\n  await f();\n  expect.unreachable();\n} catch (e) {\n  expect(e).toBeInstanceOf(Error);\n}",
    ),
  },
  {
    rule: "opentab-tests/no-skippable-expect",
    bad: inTest("const r = await f();\nr > 5 && expect(r).toBe(6);"),
    good: inTest(
      "expect.assertions(1);\nconst r = await f();\nr > 0 && expect(r).toBe(1);",
    ),
  },
  {
    rule: "opentab-tests/no-skippable-expect",
    bad: inTest("const r = await f();\nif (r > 0) {\n  expect(r).toBe(1);\n}"),
    // Every branch asserts or throws.
    good: inTest(
      "const r = await f();\nif (r > 0) {\n  expect(r).toBe(1);\n} else {\n  throw new Error('no');\n}",
    ),
  },
  {
    // Reported even beside a certain assertion: nothing says the call fails.
    rule: "opentab-tests/no-skippable-expect",
    bad: inTest(
      "await f().catch((e) => expect(e).toBe(1));\nexpect(await f()).toBe(1);",
    ),
    good: inTest("const e = await f().catch((x) => x);\nexpect(e).toBe(1);"),
  },
  {
    // A helper with a certain assertion may check an optional one too.
    rule: "opentab-tests/no-skippable-expect",
    bad: `${inTest("await expectOne(await f());")}function expectOne(n: number) { if (n > 0) expect(n).toBe(1); }`,
    good: `${inTest("await expectOne(await f());")}function expectOne(n: number, m?: number) { expect(n).toBe(1); if (m) expect(m).toBe(n); }`,
  },
  {
    rule: "vitest/no-focused-tests",
    bad: `import { it, expect } from "vitest";\nit.only("x", () => {\n  expect(1).toBe(1);\n});\n`,
    good: `import { it, expect } from "vitest";\nit("x", () => {\n  expect(1).toBe(1);\n});\n`,
  },
  {
    rule: "vitest/no-identical-title",
    bad: `import { it, expect } from "vitest";\nit("x", () => {\n  expect(1).toBe(1);\n});\nit("x", () => {\n  expect(2).toBe(2);\n});\n`,
    good: `import { it, expect } from "vitest";\nit("x", () => {\n  expect(1).toBe(1);\n});\nit("y", () => {\n  expect(2).toBe(2);\n});\n`,
  },
  {
    rule: "opentab-tests/no-self-compare-expect",
    bad: inTest("expect(true).toBe(true);"),
    good: inTest("expect(await f()).toBe(1);"),
  },
  {
    rule: "opentab-tests/no-self-compare-expect",
    bad: inTest("const r = await f();\nexpect(r).toEqual(r);"),
    // Two real results can differ, so a call on each side is left alone.
    good: inTest("expect(await f()).toEqual(await f());"),
  },
];

describe("test-file rules that catch a test that cannot fail", () => {
  it.each(cases)("$rule reports a bad test: $bad", async ({ rule, bad }) => {
    expect(await reported(bad)).toContain(rule);
  });

  it.each(cases)("$rule accepts a good test: $good", async ({ rule, good }) => {
    expect(await reported(good)).not.toContain(rule);
  });
});
