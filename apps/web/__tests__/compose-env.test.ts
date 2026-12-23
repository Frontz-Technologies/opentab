import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The worker reads mail files with AI, so it needs the same extraction
// settings as the app. Read as text: no config imports.
const root = path.resolve(__dirname, "../../..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** The lines of one top-level service of a compose file. */
function service(file: string, name: string): string {
  const lines = read(file).split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[\w-]+:\s*$/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

describe("worker environment", () => {
  it("passes the extraction flag and model to the compose worker, as to the web service", () => {
    for (const name of ["web", "worker"]) {
      const block = service("docker-compose.yml", name);
      expect(block, name).toMatch(/^\s+FEATURE_AI_EXTRACTION:/m);
      expect(block, name).toMatch(/^\s+AI_MODEL_EXTRACTION:/m);
    }
  });

  it("passes the AI budget and price list to web and worker, empty meaning unset", () => {
    for (const name of ["web", "worker"]) {
      const block = service("docker-compose.yml", name);
      expect(block, name).toMatch(
        /^\s+AI_MONTHLY_BUDGET_USD: \$\{AI_MONTHLY_BUDGET_USD:-\}$/m,
      );
      expect(block, name).toMatch(
        /^\s+AI_MODEL_PRICES: \$\{AI_MODEL_PRICES:-\}$/m,
      );
    }
  });

  it("does not give the worker the end-to-end mock model switch", () => {
    expect(service("docker-compose.yml", "worker")).not.toContain(
      "OPENTAB_E2E_MOCK_MODEL",
    );
  });

  it("lets turbo pass both variables to `pnpm dev`", () => {
    const turbo = JSON.parse(read("turbo.json")) as {
      globalPassThroughEnv: string[];
    };
    expect(turbo.globalPassThroughEnv).toEqual(
      expect.arrayContaining(["FEATURE_AI_EXTRACTION", "AI_MODEL_EXTRACTION"]),
    );
  });

  it("starts the worker with the condition that lets server-only modules load", () => {
    const pkg = JSON.parse(read("apps/web/package.json")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.worker).toContain("--conditions=react-server");
  });
});
