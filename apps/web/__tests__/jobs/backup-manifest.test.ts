import { describe, expect, it } from "vitest";
import { parseBackupManifest } from "@/lib/jobs/backup/manifest";

const path =
  "af687c21-dc6b-4aeb-a79b-8879c8c0f1fc/expenses/d7fa4edd-b100-43ad-8860-7236cec4da83.pdf";
const file = { path, size: 12, sha256: "a".repeat(64) };

describe("parseBackupManifest", () => {
  it("accepts retained attachments and a new instance with none", () => {
    expect(parseBackupManifest({ version: 1, files: [file] })).toEqual({
      version: 1,
      files: [file],
    });
    expect(parseBackupManifest({ version: 1, files: [] }).files).toEqual([]);
  });

  it("accepts a file added to a saved expense (nested key)", () => {
    const nested = {
      ...file,
      path: path.replace(
        "/expenses/",
        "/expenses/0e5c1c3a-6b1e-4a53-9d0b-2f7c8f1a9e11/",
      ),
    };
    expect(parseBackupManifest({ version: 1, files: [nested] }).files).toEqual([
      nested,
    ]);
  });

  it("accepts a legacy file with no extension or recorded hash", () => {
    const legacy = { path: path.slice(0, -4), size: 0, sha256: null };
    expect(parseBackupManifest({ version: 1, files: [legacy] }).files).toEqual([
      legacy,
    ]);
  });

  it.each([
    "/absolute/receipt.pdf",
    "../expense.pdf",
    path.replace("/expenses/", "/expenses/tmp/"),
    path.replace(".pdf", ".pdf\\other"),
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
