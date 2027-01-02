import { Linter, RuleTester } from "eslint";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/max-comment-lines.cjs");
const reasonRule = require("../../eslint-rules/comment-exception-reason.cjs");

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

const tooLong = (count: number) => ({
  messageId: "tooLong",
  data: { count, max: 2, id: "rule-to-test/max-comment-lines" },
});
const tooWide = { messageId: "tooWide", data: { max: 120 } };
const wide = "a".repeat(120);

ruleTester.run("max-comment-lines", rule, {
  valid: [
    "// one\n// two\nconst a = 1;",
    "/**\n * one\n *\n * two\n *\n * @public\n */\nconst a = 1;",
    "/**\n * one\n * @example\n * a();\n * b();\n */\nconst a = 1;",
    "// one\n// two\n\n// three\nconst a = 1;",
    "const a = 1; // one\nconst b = 2; // two\nconst c = 3; // three",
    "// one\n// two\n// eslint-disable-next-line no-undef\nfoo();",
    "// @vitest-environment jsdom\n// one\n// two",
    "/* v8 ignore next */\n// one\n// two\nfoo();",
    '/// <reference types="a" />\n/// <reference types="b" />\n/// <reference types="c" />',
    `// see https://example.com/${wide}`,
    `// eslint-disable-next-line no-undef -- ${wide}\nfoo();`,
  ],
  invalid: [
    { code: "// one\n// two\n// three", errors: [tooLong(3)] },
    { code: "const a = 1; // one\n// two\n// three", errors: [tooLong(3)] },
    { code: "/* one\n two\n three */", errors: [tooLong(3)] },
    { code: "/* one */\n// two\n/** three */", errors: [tooLong(3)] },
    {
      code: "const a = (\n  <p>\n    {/* one */}\n    {/* two */}\n    {/* three */}\n  </p>\n);",
      errors: [tooLong(3)],
    },
    {
      code: "// global state\n// eslint sees it\n// three",
      errors: [tooLong(3)],
    },
    {
      code: "/**\n * one\n * @param a two\n * @returns three\n */\nfunction f(a) {}",
      errors: [tooLong(3)],
    },
    {
      code: "/**\n * one\n * @example\n * a();\n * @returns two\n * three\n */",
      errors: [tooLong(3)],
    },
    { code: `// ${wide}`, errors: [tooWide] },
    { code: `/*\n ${wide}b\n*/`, errors: [tooWide] },
    { code: `const a = "${wide}"; // one`, errors: [tooWide] },
    { code: `// ${wide} https://example.com/a`, errors: [tooWide] },
  ],
});

describe("comment rule exceptions", () => {
  const id = "opentab-comments/max-comment-lines";
  const lint = (code: string) =>
    new Linter()
      .verify(`${code}\n/*\n one\n two\n three\n */`, {
        plugins: {
          "opentab-comments": {
            rules: {
              "max-comment-lines": rule,
              "exception-reason": reasonRule,
            },
          },
        },
        rules: {
          [id]: "error",
          "opentab-comments/exception-reason": "error",
        },
      })
      .map((message) => message.messageId);

  it("passes a next-line directive with a reason", () => {
    expect(lint(`// eslint-disable-next-line ${id} -- lock order`)).toEqual([]);
  });

  it.each([
    `// eslint-disable-next-line ${id}`,
    `// eslint-disable-next-line`,
    `/* eslint-disable ${id} */`,
    `/* eslint-disable ${id} -- lock order */`,
    `/* eslint ${id}: "off" */`,
  ])("refuses %s", (directive) => {
    expect(lint(directive)).toContain("refused");
  });
});
