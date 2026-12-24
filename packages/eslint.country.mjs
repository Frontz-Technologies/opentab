import { vitestTestConfig } from "./eslint.vitest.mjs";

// Shared ESLint config of the country packages. Each package passes its own
// `typescript-eslint`, its folder and its `@vitest/eslint-plugin` in, so this
// file needs no dependencies.
// Complexity and size rules are errors here, so the quality gate and
// `pnpm lint` agree for these packages.
export function countryPackageConfig(tseslint, rootDir, vitest) {
  return tseslint.config(
    { ignores: ["node_modules/**", "coverage/**", "test/fixtures/**"] },
    ...tseslint.configs.recommended,
    vitestTestConfig(vitest, ["test/**/*.ts"]),
    // Without a root, the parser stops when run from the repo root (quality gate).
    { languageOptions: { parserOptions: { tsconfigRootDir: rootDir } } },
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
