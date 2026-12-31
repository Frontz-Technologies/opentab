import { describe, expect, it } from "vitest";
import { parseBackupManifest } from "@/lib/jobs/backup/manifest";

const path =
  "af687c21-dc6b-4aeb-a79b-8879c8c0f1fc/files/d7fa4edd-b100-43ad-8860-7236cec4da83.pdf";
const file = { path, size: 12, sha256: "a".repeat(64) };

describe("parseBackupManifest", () => {
  it("accepts stored files and a new instance with none", () => {
    expect(parseBackupManifest({ version: 1, files: [file] })).toEqual({
      version: 1,
      files: [file],
    });
    expect(parseBackupManifest({ version: 1, files: [] }).files).toEqual([]);
  });

  it("accepts a key with no extension", () => {
    const bare = { ...file, path: path.slice(0, -4) };
    expect(parseBackupManifest({ version: 1, files: [bare] }).files).toEqual([
      bare,
    ]);
  });

  it("rejects a file without a hash", () => {
    const unhashed = { ...file, sha256: null };
    expect(() =>
      parseBackupManifest({ version: 1, files: [unhashed] }),
    ).toThrow();
  });

  it.each([
    "/absolute/receipt.pdf",
    "../expense.pdf",
    path.replace("/files/", "/files/tmp/"),
    path.replace("/files/", "/files/../files/"),
    path.replace("/files/", "/expenses/"),
    path.replace("/files/", "/sources/"),
    path.replace(".pdf", ".pdf/x"),
    path.replace(".pdf", ".pdf\\other"),
    path.replace(".pdf", ".p df"),
    path.replace(".pdf", ".verylongextension"),
    path.replace("d7fa4edd", "D7FA4EDD"),
    `${path}\n`,
  ])("rejects unsafe or temporary file key %s", (path) => {
    expect(() =>
      parseBackupManifest({ version: 1, files: [{ ...file, path }] }),
    ).toThrow();
  });

  it.each([
    { version: 2, files: [file] },
    { version: 1, files: [file, file] },
    { version: 1, files: [{ ...file, size: -1 }] },
    { version: 1, files: [{ ...file, sha256: "incorrect" }] },
  ])("rejects an invalid manifest", (manifest) => {
    expect(() => parseBackupManifest(manifest)).toThrow();
  });
});
