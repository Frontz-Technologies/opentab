import { RuleTester } from "eslint";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const rule = require("../../eslint-rules/no-error-text-in-log.cjs");
const listed: string[] = require("../../eslint-rules/legacy-error-text-loggers.json");

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const filename = path.join(WEB_ROOT, "lib/x.ts");

new RuleTester({
  languageOptions: { ecmaVersion: "latest", sourceType: "module" },
}).run("no-error-text-in-log", rule, {
  valid: [
    { code: `log.error("failed", { err, orgId });`, filename },
    { code: `logger.warn("failed", { err });`, filename },
    {
      code: `const text = err.message; throw new Error(String(err));`,
      filename,
    },
    { code: "log.error(`fixed ${id}`, { err });", filename },
    { code: `other.error("failed", { m: err.message });`, filename },
    {
      code: `log.error("failed", { m: err.message });`,
      filename: path.join(WEB_ROOT, listed[0]),
    },
  ],
  invalid: [
    {
      code: `log.error("failed", { errorMessage: err instanceof Error ? err.message : String(err) });`,
      filename,
      errors: 2,
    },
    {
      code: `log.warn("failed", { nested: { m: e.message } });`,
      filename,
      errors: 1,
    },
    { code: `logger.info("failed", { m: String(err) });`, filename, errors: 1 },
    { code: `log.error("failed", { s: err.stack });`, filename, errors: 1 },
    { code: `log.error("failed", { s: \`x \${err}\` });`, filename, errors: 1 },
    { code: `log.error("failed", { errorMessage });`, filename, errors: 1 },
  ],
});

describe("legacy error-text loggers list", () => {
  it("names only files that exist, sorted, and only shrinks", () => {
    const missing = listed.filter(
      (f) => !fs.existsSync(path.join(WEB_ROOT, f)),
    );
    expect(missing).toEqual([]);
    expect([...listed].sort()).toEqual(listed);
    expect(listed.length).toBeLessThanOrEqual(22);
  });
});
