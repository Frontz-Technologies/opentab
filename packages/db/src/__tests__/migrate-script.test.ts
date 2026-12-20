import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs entry point without types
import { runMigrations } from "../../scripts/migrate.mjs";

function sink() {
  const chunks: string[] = [];
  return { chunks, stderr: { write: (s: string) => chunks.push(s) } };
}

describe("db:migrate entry point", () => {
  it("writes the database error to stderr and returns 1", async () => {
    const { chunks, stderr } = sink();
    const run = () =>
      Promise.reject(
        new Error("Failed query", {
          cause: new Error("permission denied to create role"),
        }),
      );
    const code = await runMigrations("postgres://u:p@127.0.0.1:1/db", {
      run,
      stderr,
    });
    expect(code).toBe(1);
    expect(chunks.join("")).toContain("permission denied to create role");
  });

  it("reports a real connection failure instead of failing silently", async () => {
    const { chunks, stderr } = sink();
    const code = await runMigrations("postgres://u:p@127.0.0.1:1/db", {
      stderr,
    });
    expect(code).toBe(1);
    expect(chunks.join("")).toMatch(/db:migrate failed: \S+/);
  });

  it("fails loudly without DATABASE_URL", async () => {
    const { chunks, stderr } = sink();
    expect(await runMigrations("", { stderr })).toBe(1);
    expect(chunks.join("")).toContain("DATABASE_URL");
  });
});
