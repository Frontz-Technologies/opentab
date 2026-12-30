import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

describe("settling a stored purchase row, production paths", () => {
  it("P-15 no old draft path is left in lib", () => {
    const words =
      /draftReceived|draftFromRecord|settleForReview|settleReceivedCreditNote|matchReceivedCreditNote|builtOutcome|build\?: \(/;
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory()
          ? walk(path)
          : /\.(ts|tsx)$/.test(name)
            ? [path]
            : [];
      });
    const hits = walk(join(__dirname, "../lib")).filter((f) =>
      words.test(readFileSync(f, "utf8")),
    );
    expect(hits).toEqual([]);
  });
});
