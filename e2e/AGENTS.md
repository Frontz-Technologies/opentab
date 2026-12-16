# e2e/ (Playwright)

Specs are named like `01-auth.spec.ts`. Shared code: `fixtures.ts`, `helpers.ts`, `hydration.ts`, `seed.ts`. Skill: [writing-e2e-tests](../.claude/skills/writing-e2e-tests/SKILL.md).

- The one allowed `page.goto`: a page that runs no scripts uses `gotoNoScript(page, path)` from `fixtures.ts`.
- New auth-gated route: add it to `WARMUP_ROUTES` in `global-setup.ts`.
