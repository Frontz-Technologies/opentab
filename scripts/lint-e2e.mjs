// Lints e2e/ with e2e/eslint.config.mjs. The root has no eslint install, so
// this runs the one in apps/web with e2e/ as the working directory (ESLint
// only lints files under the folder its config sits in).
// Usage: node scripts/lint-e2e.mjs [eslint args]
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslintBin = path.join(root, "apps/web/node_modules/eslint/bin/eslint.js");

const result = spawnSync(
  process.execPath,
  [
    eslintBin,
    "--max-warnings",
    "0",
    ...(process.argv.slice(2).length ? process.argv.slice(2) : ["."]),
  ],
  { cwd: path.join(root, "e2e"), stdio: "inherit" },
);
process.exit(result.status ?? 1);
