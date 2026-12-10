# tool-catalogue (assistant tools)

Read-only tools that return `{ data, meta }`. Import from other modules only through `index.ts`. Docs: `docs/ARCHITECTURE.md`, "Tool Catalogue". Skill for tests: `writing-unit-tests`.

- Figures come from `@/lib/reports` (and its `basis.ts`). Never write a second query for a number a report page already shows: the two would drift.
- Limits go in `meta.caveats` as a code in `CAVEAT_TEXT` (`meta.ts`). The list holds at most `MAX_CAVEATS`, and `get-tax-set-aside.ts` is already at it. Count before you add a code.
- Sync status (`connector-status.ts`): a `mailbox:<id>` row counts only while its mailbox account exists, a `mydata:` row only with an active credential. Tests seed mailboxes with `seedMailboxSync`, never by hand.
- Dates and months follow the user's time zone, through `resolvePeriod` (`period.ts`). A UTC date puts late-evening invoices in the wrong month.
- Names from third-party documents go through `sanitizeUntrusted` (`sanitize.ts`), because a model reads them.
- Tax figures: change the country provider tables, not the tool.
- Every tool change updates its golden in `__tests__/assistant-eval/`, by hand-checked numbers.
