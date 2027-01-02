// The comment rules, for every ESLint config. See docs/CONVENTIONS.md "Comment hygiene".
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const commentPlugins = {
  "opentab-comments": {
    rules: {
      "max-comment-lines": require("../apps/web/eslint-rules/max-comment-lines.cjs"),
      "exception-reason": require("../apps/web/eslint-rules/comment-exception-reason.cjs"),
    },
  },
};

export const commentConfig = {
  plugins: commentPlugins,
  rules: {
    "opentab-comments/max-comment-lines": "error",
    "opentab-comments/exception-reason": "error",
  },
};
