import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import listed from "../../eslint-rules/legacy-shared-db-importers.json";

const { isSharedDbSource } = createRequire(import.meta.url)(
  "../../eslint-rules/no-shared-db-import.cjs",
) as { isSharedDbSource: (source: string, fromFile: string) => boolean };

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const IMPORT_SOURCE = /from\s+["']([^"']+)["']/g;

function importsSharedDb(text: string, file: string): boolean {
  return [...text.matchAll(IMPORT_SOURCE)].some((m) =>
    isSharedDbSource(m[1], file),
  );
}

// The list shrinks only: a file that no longer imports the shared db must
// leave it, so the lint rule covers that file again.
describe("legacy shared-db importers list", () => {
  it("names only files that still import the shared db", () => {
    const stale = (listed as string[]).filter((file) => {
      const full = path.join(WEB_ROOT, file);
      return (
        !fs.existsSync(full) ||
        !importsSharedDb(fs.readFileSync(full, "utf8"), full)
      );
    });
    expect(stale).toEqual([]);
  });

  it("only shrinks", () => {
    // 171 importers by alias, plus scripts/run-tool.ts, which imports the
    // pool by a relative path the earlier rule did not resolve.
    expect((listed as string[]).length).toBeLessThanOrEqual(126);
  });

  it("is sorted and has no duplicates", () => {
    const files = listed as string[];
    expect(files).toEqual([...new Set(files)].sort());
  });
});
