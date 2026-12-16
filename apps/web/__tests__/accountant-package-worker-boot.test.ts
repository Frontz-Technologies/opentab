import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

// The worker starts under `--conditions=react-server`, where the React build
// of next-intl cannot load. Only a real tsx process shows whether the package
// text code avoids it.

const webRoot = path.resolve(__dirname, "..");
const tsxCli = createRequire(path.join(webRoot, "package.json")).resolve(
  "tsx/cli",
);

describe("accountant package worker boot", () => {
  it("loads the package text under the react-server condition", () => {
    const run = spawnSync(
      process.execPath,
      [
        tsxCli,
        "--conditions=react-server",
        "-e",
        "Promise.all([import('./lib/accountant-package/missing-text.ts'), import('./lib/accountant-package/share-i18n.ts')]).then(() => console.log('missing-text-ok'))",
      ],
      { cwd: webRoot, encoding: "utf8", timeout: 90_000 },
    );
    expect(run.stderr).not.toContain("createContext");
    expect(run.stdout).toContain("missing-text-ok");
  }, 120_000);
});
