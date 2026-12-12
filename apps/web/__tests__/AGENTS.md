# `apps/web/__tests__` (Vitest)

Skill: `writing-unit-tests`. Group tests by area, name them kebab-case `*.test.ts`, keep shared helpers in `helpers/`.

- Write the test first and watch it fail once. A test that never failed proves nothing.
- Database: `createTestDb()` builds PGlite from raw SQL in `packages/db/src/test-utils.ts`, not from the Drizzle schema. A new column goes there too, or tests miss it.
- Mailbox sync rows: use `seedMailboxSync` from `helpers/mailbox-sync.ts`. A sync row without its account is ignored, and an ESLint rule rejects a raw insert with a literal or template `mailbox:` key.
- Guard tests check the repo itself: `docs-references`, `env-samples`, `route-literals-exist`, `turbo-env`, `compose-env`, `e2e-port`, `workflows-concurrency`, `workflows-merge-group`. Read the failing one: fix the repo, and change a guard only when the rule itself changes.
- Constructor mocks use `function`, not an arrow: Vitest 5 fails on `new` with an arrow.
- Coverage thresholds only go up.
- Assistant-eval goldens: work each number by hand, never paste output. Rules in `assistant-eval/README.md`.
