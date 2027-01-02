# `apps/web/__tests__` (Vitest)

Skill: `writing-unit-tests`. Group tests by area, name them kebab-case `*.test.ts`, keep shared helpers in `helpers/`.

- Write the test first and watch it fail once. A test that never failed proves nothing.
- Database: `createTestDb()` builds PGlite by running `packages/db/migrations`. A new column needs `pnpm db:generate` first, or tests miss it.
- Mailbox sync rows: use `seedMailboxSync` from `helpers/mailbox-sync.ts`. A sync row without its account is ignored, and an ESLint rule rejects a raw insert with a literal or template `mailbox:` key.
- Guard tests check the repo itself: `docs-references`, `env-samples`, `route-literals-exist`, `turbo-env`, `compose-env`, `e2e-port`, `workflows-concurrency`, `workflows-merge-group`. Read the failing one: fix the repo, and change a guard only when the rule itself changes.
- Constructor mocks use `function`, not an arrow: Vitest 5 fails on `new` with an arrow.
- Coverage thresholds only go up.
- A test that reads repository files, scans the source or runs a script is named `*.repo.test.ts`; a test that needs a text or JSON file imports it instead of reading it. `repo-test-names.repo.test.ts` checks this.
- ESLint rejects a test that cannot fail (`packages/eslint.vitest.mjs`): no assertion (helpers named `expect<Name>` count, so does `expect.unreachable`), a floating `expect(...).rejects`, an `expect` that only runs in an `if` or `catch` the test has no other assertion for, `expect(x).toBe(x)`, `.only`, a duplicate title. A guard that must fail the run calls `expect.unreachable(message)`.
- Assistant-eval goldens: work each number by hand, never paste output. Rules in `assistant-eval/README.md`.

## Timing and isolation

An ESLint rule rejects `new Promise((r) => setTimeout(r, N))` and `setTimeout` from `node:timers/promises` in tests. It does not see a namespace import or `globalThis.setTimeout`: do not use those either.

- Wait for the condition, never for a fixed time: `vi.waitFor`, `expect.poll`, the library's own flush or close, or a deferred promise the test resolves. To give other code one turn, use `setImmediate`.
- Give `vi.waitFor` an explicit `timeout` (it defaults to 1 s). `expect.poll` too, for a slow condition.
- A fixed wait is fine only when the test proves that something did not happen. Add `// eslint-disable-next-line no-restricted-syntax -- <reason>` above it.
- Use fake timers (`vi.useFakeTimers`, `vi.setSystemTime`) for dates, timeouts and retries. When a real clock cannot be moved (a mail server), poll the value you wait for.
- Each test seeds its own data and restores spies, env vars and module singletons in `afterEach`.
- Test servers listen on `127.0.0.1` with port 0, and tests use no real DNS or remote services.
- Don't use `retry` to hide a race.
