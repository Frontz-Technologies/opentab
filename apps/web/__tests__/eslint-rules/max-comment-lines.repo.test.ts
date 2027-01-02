import { Linter, RuleTester } from "eslint";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/max-comment-lines.cjs");

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
});

const tooLong = (count: number) => ({
  messageId: "tooLong",
  data: { count, max: 2, id: "rule-to-test/max-comment-lines" },
});

ruleTester.run("max-comment-lines", rule, {
  valid: [
    "// one\n// two\nconst a = 1;",
    "/**\n * one\n *\n * two\n *\n * @public\n */\nconst a = 1;",
    "/**\n * one\n * @example\n * a();\n * b();\n */\nconst a = 1;",
    "// one\n// two\n\n// three\nconst a = 1;",
    "const a = 1; // one\nconst b = 2; // two\nconst c = 3; // three",
    "// one\n// two\n// eslint-disable-next-line no-undef\nfoo();",
    "/* Copyright (c) X\n * a\n * b\n */",
    "// @generated\n\n// a\n// b\n// c",
  ],
  invalid: [
    { code: "// one\n// two\n// three", errors: [tooLong(3)] },
    { code: "const a = 1; // one\n// two\n// three", errors: [tooLong(3)] },
    { code: "/* one\n two\n three */", errors: [tooLong(3)] },
    {
      code: "/**\n * one\n * @param a two\n * @returns three\n */\nfunction f(a) {}",
      errors: [tooLong(3)],
    },
    {
      code: "/**\n * one\n * @example\n * a();\n * @returns two\n * three\n */",
      errors: [tooLong(3)],
    },
  ],
});

describe("max-comment-lines exception", () => {
  const id = "opentab-comments/max-comment-lines";
  const lint = (directive: string) =>
    new Linter()
      .verify(`${directive}\n/*\n one\n two\n three\n */`, {
        plugins: {
          "opentab-comments": { rules: { "max-comment-lines": rule } },
        },
        rules: { [id]: "error" },
      })
      .map((message) => message.messageId);

  it("passes with a reason", () => {
    expect(lint(`// eslint-disable-next-line ${id} -- lock order`)).toEqual([]);
  });

  it("refuses an exception without a reason", () => {
    expect(lint(`// eslint-disable-next-line ${id}`)).toEqual(["noReason"]);
  });
});
