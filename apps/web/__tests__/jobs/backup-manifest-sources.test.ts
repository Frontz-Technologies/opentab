import { describe, expect, it } from "vitest";
import { parseBackupManifest } from "@/lib/jobs/backup/manifest";

describe("parseBackupManifest source files", () => {
  const org = "af687c21-dc6b-4aeb-a79b-8879c8c0f1fc";
  const hash = "b".repeat(64);
  const source = { path: `${org}/sources/${hash}.pdf`, size: 5, sha256: hash };

  it("accepts the key of an uploaded receipt", () => {
    const upload = { ...source, path: `${org}/files/${hash}.pdf` };
    expect(parseBackupManifest({ version: 1, files: [upload] }).files).toEqual([
      upload,
    ]);
  });

  it("accepts a source key with and without an extension", () => {
    const bare = { ...source, path: `${org}/sources/${hash}` };
    expect(
      parseBackupManifest({ version: 1, files: [source, bare] }).files,
    ).toEqual([source, bare]);
  });

  it.each([
    `${org}/sources/${"B".repeat(64)}.pdf`,
    `${org}/sources/${"b".repeat(63)}.pdf`,
    `${org}/sources/${"b".repeat(65)}.pdf`,
    `${org}/sources/tmp/${hash}.pdf`,
    `${org}/sources/../expenses/${hash}.pdf`,
    `${org}/sources/${hash}.pdf/x`,
    `${org}/sources/${hash}.p df`,
    `${org}/sources/${hash}.verylongextension`,
    `${org}/sources/${hash}.pdf\n`,
    `${org}/other/${hash}.pdf`,
  ])("rejects an unsafe or malformed source key %s", (path) => {
    expect(() =>
      parseBackupManifest({ version: 1, files: [{ ...source, path }] }),
    ).toThrow();
  });
});
