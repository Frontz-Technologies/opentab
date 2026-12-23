import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
// Spelled in two parts so this file is not a hit for itself.
const OLD_NAME = "NEXT_PUBLIC_" + "DEMO_SAMPLE_DATA_ENABLED";

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(
      (f) => f && f !== "pnpm-lock.yaml" && fs.existsSync(path.join(root, f)),
    );
}

describe("demo login setting in the repo", () => {
  it("has no file that still uses the build-time name", () => {
    const hits = trackedFiles().filter((f) =>
      fs.readFileSync(path.join(root, f), "utf8").includes(OLD_NAME),
    );
    expect(hits).toEqual([]);
  });

  it("is passed on by production Compose, off unless set", () => {
    const compose = fs.readFileSync(
      path.join(root, "docker-compose.yml"),
      "utf8",
    );
    expect(compose).toMatch(
      /^ {6}DEMO_SAMPLE_DATA_ENABLED: \$\{DEMO_SAMPLE_DATA_ENABLED:-false\}$/m,
    );
  });

  it("tells self-hosters in the upgrade notes that true opens a public demo", () => {
    const doc = fs.readFileSync(
      path.join(root, "docs/self-hosting.md"),
      "utf8",
    );
    expect(doc).toMatch(/DEMO_SAMPLE_DATA_ENABLED/);
    expect(doc).toMatch(/NEXT_PUBLIC_` copy[^.]*ignored/);
    expect(doc).toMatch(/public demo/);
  });
});
