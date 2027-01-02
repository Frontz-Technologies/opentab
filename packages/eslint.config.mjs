// Lints the shared ESLint files of this folder. Run by scripts/lint-root.mjs.
import { commentConfig } from "./eslint.comments.mjs";

export default [{ ignores: ["*/**"] }, commentConfig];
