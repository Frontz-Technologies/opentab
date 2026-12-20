import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import listed from "../../eslint-rules/legacy-shared-db-importers.json";

const WEB_ROOT = path.resolve(__dirname, "..", "..");
const SHARED_DB_IMPORT = /from\s+["'](@\/lib|\.{1,2})\/db["']/;

// The list shrinks only: a file that no longer imports the shared db must
// leave it, so the lint rule covers that file again.
describe("legacy shared-db importers list", () => {
  it("names only files that still import the shared db", () => {
    const stale = (listed as string[]).filter((file) => {
      const full = path.join(WEB_ROOT, file);
      return (
        !fs.existsSync(full) ||
        !SHARED_DB_IMPORT.test(fs.readFileSync(full, "utf8"))
      );
    });
    expect(stale).toEqual([]);
  });

  it("is sorted and has no duplicates", () => {
    const files = listed as string[];
    expect(files).toEqual([...new Set(files)].sort());
  });
});
