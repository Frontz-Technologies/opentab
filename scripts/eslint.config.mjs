// Lint for scripts/, comment rules only. Run with `pnpm lint:root`.
import { createRequire } from "node:module";
import { commentConfig } from "../packages/eslint.comments.mjs";

const require = createRequire(
  new URL("../apps/web/package.json", import.meta.url),
);
// Block 1 of eslint-config-next is the TypeScript parser setup.
const tsParser = require("eslint-config-next")[1];

export default [{ ...tsParser, files: ["**/*.ts"] }, commentConfig];
