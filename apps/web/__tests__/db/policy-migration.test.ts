import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const folder = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "packages",
  "db",
  "migrations",
);

const SUFFIXES = ["_policies_raise.sql", "_line_policies.sql"];

function statementsOf(suffix: string): string[] {
  const files = readdirSync(folder).filter((f) => f.endsWith(suffix));
  expect(files, suffix).toHaveLength(1);
  return readFileSync(join(folder, files[0]!), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);
}

describe.each(SUFFIXES)("policy migration %s", (suffix) => {
  it("limits its wait for the table lock", () => {
    expect(statementsOf(suffix)[0]).toMatch(
      /^SET LOCAL lock_timeout = '\d+s';?$/,
    );
  });

  it("gives the limit back at its end, so later migrations in the run wait as before", () => {
    expect(statementsOf(suffix).at(-1)).toMatch(
      /^SET LOCAL lock_timeout = 0;?$/,
    );
  });
});
