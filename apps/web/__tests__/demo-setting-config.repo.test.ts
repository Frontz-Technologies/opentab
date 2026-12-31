import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
describe("demo login setting in the repo", () => {
  it("is passed on by production Compose, off unless set", () => {
    const compose = fs.readFileSync(
      path.join(root, "docker-compose.yml"),
      "utf8",
    );
    expect(compose).toMatch(
      /^ {6}DEMO_SAMPLE_DATA_ENABLED: \$\{DEMO_SAMPLE_DATA_ENABLED:-false\}$/m,
    );
  });

  it("tells self-hosters that true opens a public demo", () => {
    const doc = fs.readFileSync(
      path.join(root, "docs/self-hosting.md"),
      "utf8",
    );
    expect(doc).toMatch(/DEMO_SAMPLE_DATA_ENABLED/);
    expect(doc).toMatch(/public demo/);
  });
});
