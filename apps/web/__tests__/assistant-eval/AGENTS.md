# assistant-eval (goldens)

`tools.eval.test.ts` runs each tool on a seeded PGlite database at a fixed clock and compares the result with `golden/<fixture>/<tool>.<case>.json`. Read `README.md` first: it works every number by hand.

- Never paste a tool's output into a golden. When a test fails, decide which side is wrong, then edit. The README arithmetic and the golden change together.
- Add rows to a new fixture, not an old one: each fixture feeds many goldens. Name every new golden in `README.md`.
- Every golden carries the tool's `HEADLINE_FIELDS` (in the test). Arrays must match in length; objects match partly.
- The report page query (`getRevenue`, `getOutstanding`, `getMonthChecklist`) must give the same number.
- Seed mailboxes with `seedMailboxSync` (`__tests__/helpers/mailbox-sync.ts`). A raw `mailbox:` sync insert is a lint error.
- Tax goldens stay "unverified" (`reviewStatus: "unreviewed"` in the golden) until `taxRules.reviewedOn` is set in `lib/country/providers/gr.ts`.

Run: `pnpm --filter @opentab/web exec vitest run __tests__/assistant-eval`
