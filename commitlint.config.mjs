// Conventional Commits, as AGENTS.md asks: feat, fix, refactor, test, docs,
// chore, ci, style, perf, build, revert. Body lines may run long (logs, URLs).
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
  },
};
