# e2e/ (Playwright)

Specs are named like `01-auth.spec.ts`. Shared code: `fixtures.ts`, `helpers.ts`, `hydration.ts`, `seed.ts`. Skill: [writing-e2e-tests](../.claude/skills/writing-e2e-tests/SKILL.md).

- Load pages with `gotoReady` / `reloadReady` (or `goReady` / `reloadHydrated`). A fill before hydration is lost, and `page.goto` / `page.reload` are lint errors. The one exception is `gotoNoScript(page, path)`, for a page that runs no scripts.
- New auth-gated route: add it to `WARMUP_ROUTES` in `global-setup.ts`.
