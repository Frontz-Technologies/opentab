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

describe("policy migration", () => {
  it("limits its wait for the table lock", () => {
    const files = readdirSync(folder).filter((f) =>
      f.endsWith("_policies_raise.sql"),
    );
    expect(files).toHaveLength(1);
    const text = readFileSync(join(folder, files[0]!), "utf8");
    expect(text.split("\n")[0]).toMatch(/^SET LOCAL lock_timeout = '\d+s';/);
  });

  it("gives the limit back at its end, so later migrations in the run wait as before", () => {
    const text = readFileSync(
      join(
        folder,
        readdirSync(folder).find((f) => f.endsWith("_policies_raise.sql"))!,
      ),
      "utf8",
    );
    const statements = text
      .split("--> statement-breakpoint")
      .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
      .filter(Boolean);
    expect(statements.at(-1)).toMatch(/^SET LOCAL lock_timeout = 0;?$/);
  });
});
