# mailbox (IMAP intake)

Strict module: import only through `index.ts`. One IMAP account per org; the poll runs in the worker (`docs/ARCHITECTURE.md`, "Mailbox module").

- Count a failure against a mail only when the mail causes it (a dropped connection counts on purpose). A fault on our side (store, database, decrypt) must not push a mail toward the give-up count.
- Stop bringing in files when the account, server, login or folder changed or the mailbox was switched off. `mayBringIn` in `run.ts` re-checks before each file, not once at the start.
- Keep the saved-host check the same as Test: loopback and private servers are refused unless `ALLOW_PRIVATE_MAILBOX_HOSTS=true` (`account.ts`, `endpoint.ts`).
- Seed tests with `seedMailboxSync` (`apps/web/__tests__/helpers/mailbox-sync.ts`). A hand-written `mailbox:<id>` sync row is a lint error: it counts only while the account exists.
- Keep mail bodies, subjects and addresses out of logs and model input; logs hold counts and codes.
