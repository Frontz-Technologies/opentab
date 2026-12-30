import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");

// Loaders that hide what a test reads: module/require loaders, pathToFileURL,
// the scan and server-actions helpers, and the tax-tables check script.
const LOADS =
  /(?:from|import\(|require\()\s*["'](?:node:module|module|eslint)["']|\bpathToFileURL\b|\/helpers\/(?:[a-z-]+-scan|server-actions)["']|\/tax-tables\/check\.mjs["']/;
// File-system or process imports: the test touches files or runs a command.
const FILES =
  /(?:from|import\(|require\()\s*["'](?:node:)?(?:fs|fs\/promises|child_process)["']/;
// Scratch-folder creation: reads land in a temp dir, not the repository.
const TEMP = /\bmkdtemp(?:Sync)?\(|\bwithBackupScratch\b/;
// Anchors that reveal which files a test reads.
const PLACE = /\b__dirname\b|\b__filename\b|\bimport\.meta\b|\bprocess\.cwd\(/;

function readsRepo(text: string): boolean {
  return (
    LOADS.test(text) ||
    (FILES.test(text) && (PLACE.test(text) || !TEMP.test(text)))
  );
}

// Exceptions, keyed by repository-root path. "Runs every test" comes from
// forceRerunTriggers in the vitest configs: a change to those inputs selects
// every test, so these tests run then too.
const ALLOWED: Record<string, string> = {
  "apps/web/__tests__/demo-reset-every-table.test.ts":
    "reads the migrations; a change there runs every test",
  "apps/web/__tests__/logging/flush-on-shutdown.test.ts":
    "reads the installed Next.js; lockfile and patches run every test",
  "apps/web/__tests__/mydata-inbound-robustness.test.ts":
    "reads XML fixtures; a change there runs every test",
  "apps/web/__tests__/next-react-ping-patch.test.ts":
    "reads the installed Next.js; lockfile and patches run every test",
  "apps/web/__tests__/proposal-card.test.tsx":
    "reads only files it also imports",
  "packages/country-gr/test/mydata/fixtures.test.ts":
    "reads XML fixtures; a change there runs every test",
  "packages/db/src/__tests__/migrations.test.ts":
    "reads the migrations and drizzle.config.ts; a change there runs every test",
  "packages/db/src/__tests__/test-utils-generated.test.ts":
    "reads the migrations and test-utils.ts; a change there runs every test",
};

function listedFiles(): string[] {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "apps/web/__tests__",
      "packages",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter((f) => f && fs.existsSync(path.join(root, f)));
}

// Candidate tests: *.test.ts(x) that CI would only reach through imports,
// so a test that reads the repository must be named *.repo.test.ts.
function candidates(): string[] {
  return listedFiles().filter(
    (f) =>
      /\.test\.tsx?$/.test(f) &&
      !f.includes(".repo.test.") &&
      !f.includes(".pg.test."),
  );
}

function read(f: string): string {
  return fs.readFileSync(path.join(root, f), "utf8");
}

describe("tests that read the repository are named *.repo.test.ts", () => {
  it("has no unnamed test that reads the repository", () => {
    // Rename the file to *.repo.test.ts, or import the JSON file instead of
    // reading it. Add an ALLOWED entry only when a forceRerunTriggers entry
    // covers what the test reads.
    const offenders = candidates().filter(
      (f) => readsRepo(read(f)) && !(f in ALLOWED),
    );
    expect(offenders).toEqual([]);
  });

  it("keeps every exception: it still exists and still reads files", () => {
    const files = new Set(candidates());
    const gone = Object.keys(ALLOWED).filter(
      (f) => !files.has(f) || !readsRepo(read(f)),
    );
    expect(gone).toEqual([]);
  });

  it("packages have no *.repo.test files", () => {
    // Their test:affected script has no always-run call, unlike apps/web:
    // the forceRerunTriggers of each package cover the repository inputs
    // its tests read, so no naming is needed there.
    const offenders = listedFiles().filter(
      (f) => f.startsWith("packages/") && f.includes(".repo.test."),
    );
    expect(offenders).toEqual([]);
  });

  it("the condition finds each way of reading", () => {
    const results = {
      fsReadWithDirname: readsRepo(
        'import fs from "node:fs";\nfs.readFileSync(join(__dirname, "x.json"));',
      ),
      tempFolderOnly: readsRepo(
        'import { mkdtempSync } from "node:fs";\nconst dir = mkdtempSync(tmpdir());',
      ),
      tempFolderWithDirname: readsRepo(
        'import { mkdtempSync } from "node:fs";\nconst dir = mkdtempSync(join(__dirname, "t"));',
      ),
      createRequire: readsRepo('import { createRequire } from "node:module";'),
      scanHelperImport: readsRepo(
        'import { scan } from "../helpers/route-scan";',
      ),
      noReading: readsRepo('import { describe } from "vitest";'),
    };
    expect(results).toEqual({
      fsReadWithDirname: true,
      tempFolderOnly: false,
      tempFolderWithDirname: true,
      createRequire: true,
      scanHelperImport: true,
      noReading: false,
    });
  });
});
