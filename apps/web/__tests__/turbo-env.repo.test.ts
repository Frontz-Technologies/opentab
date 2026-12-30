import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The scripted chat model is gated by OPENTAB_E2E_MOCK_MODEL. Only the e2e
// setup may turn it on, and turbo must pass the variable through.
const repoRoot = path.resolve(__dirname, "../../..");
const VARIABLE = "OPENTAB_E2E_MOCK_MODEL";

function read(relative: string): string {
  return fs.readFileSync(path.join(repoRoot, relative), "utf-8");
}

describe(`${VARIABLE} wiring`, () => {
  it("is passed through by turbo", () => {
    const turbo = JSON.parse(read("turbo.json")) as {
      globalPassThroughEnv: string[];
    };
    expect(turbo.globalPassThroughEnv).toContain(VARIABLE);
  });

  it("is set by the Playwright config and the e2e workflow", () => {
    expect(read("playwright.config.ts")).toContain(`${VARIABLE}: "1"`);
    expect(read(".github/workflows/e2e.yml")).toContain(`${VARIABLE}: "1"`);
  });

  it("is set by no other workflow", () => {
    const dir = path.join(repoRoot, ".github/workflows");
    const others = fs
      .readdirSync(dir)
      .filter((name) => /\.ya?ml$/.test(name) && name !== "e2e.yml")
      .filter((name) =>
        fs.readFileSync(path.join(dir, name), "utf-8").includes(VARIABLE),
      );
    expect(others).toEqual([]);
  });

  it("is set by no compose or env example file", () => {
    const files = [
      ...fs
        .readdirSync(path.join(repoRoot, "docker"))
        .map((name) => path.join("docker", name)),
      ".env.example",
    ].filter((file) => fs.existsSync(path.join(repoRoot, file)));
    const offenders = files.filter(
      (file) =>
        fs.statSync(path.join(repoRoot, file)).isFile() &&
        read(file).includes(VARIABLE),
    );
    expect(offenders).toEqual([]);
  });
});
