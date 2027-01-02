// Shared ESLint config of the country packages. Each package passes its own
// `typescript-eslint` and its folder in, so this file needs no dependencies.
// Complexity and size rules are errors here, so the quality gate and
// `pnpm lint` agree for these packages.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const maxCommentLines = require("../apps/web/eslint-rules/max-comment-lines.cjs");

export function countryPackageConfig(tseslint, rootDir) {
  return tseslint.config(
    { ignores: ["node_modules/**", "coverage/**", "test/**"] },
    ...tseslint.configs.recommended,
    // Without a root, the parser stops when run from the repo root (quality gate).
    { languageOptions: { parserOptions: { tsconfigRootDir: rootDir } } },
    {
      plugins: {
        "opentab-comments": {
          rules: { "max-comment-lines": maxCommentLines },
        },
      },
      rules: { "opentab-comments/max-comment-lines": "error" },
    },
    {
      files: ["src/**/*.ts"],
      rules: {
        complexity: ["error", 20],
        "max-lines": [
          "error",
          { max: 500, skipBlankLines: true, skipComments: true },
        ],
        "max-lines-per-function": [
          "error",
          { max: 120, skipBlankLines: true, skipComments: true },
        ],
        "max-depth": ["error", 4],
        // A country package talks to core only through the host port.
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              { group: ["@/*"], message: "Use the host port, not core." },
              {
                group: ["@opentab/db", "@opentab/db/*", "@opentab/web"],
                message: "Use the host port, not the database.",
              },
            ],
          },
        ],
      },
    },
  );
}
