// Lints e2e/, scripts/ and packages/eslint.*.mjs with the eslint of apps/web (the root has none).
// Usage: node scripts/lint-root.mjs [eslint args]
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslintBin = path.join(root, "apps/web/node_modules/eslint/bin/eslint.js");
const args = process.argv.slice(2);

// ESLint only lints files under the folder its config sits in.
const failed = ["e2e", "scripts", "packages"].filter((folder) => {
  const result = spawnSync(
    process.execPath,
    [eslintBin, "--max-warnings", "0", ...(args.length ? args : ["."])],
    { cwd: path.join(root, folder), stdio: "inherit" },
  );
  return result.status !== 0;
});
process.exit(failed.length ? 1 : 0);
