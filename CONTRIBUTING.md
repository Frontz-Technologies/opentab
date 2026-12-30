# Contributing to OpenTab

## Setup

Follow the README to start the stack. The short version is `make dev` (Docker)
or `pnpm dev` with Postgres and Redis running. Agents and humans share the same
guide: [AGENTS.md](AGENTS.md), which links to the project skills in
`.claude/skills/`.

## Making a change

1. Open or pick an issue. Feature issues list acceptance criteria.
2. Branch from `main`: `feature/<issue>-<slug>` or `fix/<issue>-<slug>`.
3. Keep the change small: one thing per PR, about 300 lines of code.
4. Commit with [Conventional Commits](https://www.conventionalcommits.org)
   (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `ci:`, `refactor:`). The
   commit-msg hook checks this.
5. Before pushing, run `pnpm check` (lint, typecheck, tests).
6. Open a PR with the template filled in. User-visible changes need a
   happy-path Playwright spec in `e2e/` and screenshots in the PR.

## What CI checks

Every PR runs formatting, lint (including the project rules in
`apps/web/eslint-rules/`), typecheck, the unit tests your change can affect, the
build, the e2e suite, and security scans. The merge queue then runs all unit
tests with coverage thresholds. A PR merges when all of them pass.

## Releases

Versions and the changelog come from commit types, so write commits as
Conventional Commits. While the version is below 1.0, `feat` bumps the minor
version, `fix` bumps the patch version, and a breaking change (`feat!:` or a
`BREAKING CHANGE:` footer) bumps the minor version. See the
[default versioning strategy](https://github.com/googleapis/release-please/blob/main/src/versioning-strategies/default.ts)
and [how to write commits](https://github.com/googleapis/release-please-action#how-should-i-write-my-commits).
`release-please-config.json` decides which other types show in the changelog:
`feat`, `fix`, `perf` and `refactor` are listed, while `chore`, `docs`, `test`,
`ci` and `build` are hidden.

release-please keeps one open release PR on `main` with the next version and
the changelog entries. Merging that PR creates the `vX.Y.Z` tag and the GitHub
release. Never edit `CHANGELOG.md` by hand: release-please writes it.

The release PR only gets CI checks, and the tag only triggers a deploy, when the
workflow uses the `RELEASE_PLEASE_TOKEN` secret instead of the default token.
Scope that token to this repository only, with just Contents and Pull requests
write access. Use either a fine-grained PAT or a GitHub App installation token.

## Security

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).
