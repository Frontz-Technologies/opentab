import { describe, expect, it } from "vitest";
import { parseBackupManifest } from "@/lib/jobs/backup/manifest";

describe("parseBackupManifest file keys", () => {
  const org = "af687c21-dc6b-4aeb-a79b-8879c8c0f1fc";
  const file = {
    path: `${org}/files/${org}.pdf`,
    size: 5,
    sha256: "b".repeat(64),
  };

  it("accepts a file key with and without an extension", () => {
    const bare = { ...file, path: `${org}/files/${org.replace("af", "bf")}` };
    expect(
      parseBackupManifest({ version: 1, files: [file, bare] }).files,
    ).toEqual([file, bare]);
  });

  it.each([
    `${org}/files/tmp/${org}.pdf`,
    `${org}/files/../expenses/${org}.pdf`,
    `${org}/files/${org}.pdf/x`,
    `${org}/files/${org}.p df`,
    `${org}/files/${org}.verylongextension`,
    `${org}/files/${org}.pdf\n`,
    `${org}/sources/${"b".repeat(64)}.pdf`,
    `${org}/other/${org}.pdf`,
  ])("rejects an unsafe or unknown key %s", (path) => {
    expect(() =>
      parseBackupManifest({ version: 1, files: [{ ...file, path }] }),
    ).toThrow();
  });
});
