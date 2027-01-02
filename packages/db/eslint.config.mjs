import vitest from "@vitest/eslint-plugin";
import tseslint from "typescript-eslint";
import { commentConfig } from "../eslint.comments.mjs";
import { vitestTestConfig } from "../eslint.vitest.mjs";

// Only the test and comment rules: this package has no other lint config.
export default tseslint.config(
  { ignores: ["node_modules/**", "coverage/**", "dist/**", "migrations/**"] },
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  commentConfig,
  vitestTestConfig(vitest, ["src/__tests__/**/*.ts"]),
);
