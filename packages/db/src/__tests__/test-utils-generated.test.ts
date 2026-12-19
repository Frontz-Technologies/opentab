import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("test-utils", () => {
  it("has no hand-written DDL: the schema comes from the migrations", () => {
    const source = readFileSync(join(__dirname, "..", "test-utils.ts"), "utf8");
    expect(source).not.toMatch(/CREATE\s+(TABLE|TYPE|INDEX)/i);
  });
});
