import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Every env var allow-listed in turbo.json must be documented in at least one
// sample env file, so a new var never ships without a hint of what to set.
// See the running-local-stack skill.
const root = path.resolve(__dirname, "../../..");
const SAMPLE_FILES = [
  ".env.example",
  "apps/web/.env.example",
  "docker/.env.sample",
  "docker/.env.dev.sample",
  "docker/.env.backup.example",
];
// Read only to warn that they are no longer used.
const DEPRECATED = new Set(["OPENROUTER_MODEL"]);
// Test-only switches that must stay out of sample files, so nobody copies them
// into a real deployment (turbo-env.test.ts checks they stay out).
const TEST_ONLY = new Set(["OPENTAB_E2E_MOCK_MODEL"]);

function documentedVars(): Set<string> {
  const names = new Set<string>();
  for (const file of SAMPLE_FILES) {
    const text = fs.readFileSync(path.join(root, file), "utf-8");
    for (const m of text.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)) {
      names.add(m[1]);
    }
  }
  return names;
}

describe("env sample files", () => {
  it("lists each production Compose input exactly once", () => {
    const compose = fs.readFileSync(
      path.join(root, "docker-compose.yml"),
      "utf-8",
    );
    const sample = fs.readFileSync(
      path.join(root, "docker/.env.sample"),
      "utf-8",
    );
    const inputs = new Set(
      [...compose.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]+)[}:]/g)].map(
        (m) => m[1],
      ),
    );
    const entries = [...sample.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map(
      (m) => m[1],
    );

    expect(entries.sort()).toEqual([...inputs].sort());
  });

  it("document every var in turbo.json globalPassThroughEnv", () => {
    const turbo = JSON.parse(
      fs.readFileSync(path.join(root, "turbo.json"), "utf-8"),
    ) as { globalPassThroughEnv: string[] };
    const documented = documentedVars();
    const undocumented = turbo.globalPassThroughEnv.filter(
      (name) =>
        !documented.has(name) && !DEPRECATED.has(name) && !TEST_ONLY.has(name),
    );
    expect(undocumented).toEqual([]);
  });
});
