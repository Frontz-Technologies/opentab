# settings/integrations

One folder per integration (`mydata/`, `mailbox/`, `ai/`, `fx/`, `business-lookup/`, `connected-apps/`). `[slug]/` serves only integrations that have no page of their own.

- Revalidate and redirect only to a route that exists. Keep the path in a path const (`apps/web/app/(app)/settings/integrations/mydata/paths.ts`); `apps/web/__tests__/route-literals-exist.repo.test.ts` fails a literal path that matches no route; a const is the real guard.
- Do not serve a provider with its own page from `[slug]`: the page calls `notFound()` for it.
- Export only async server actions from a `"use server"` file. Put helpers (`mydata/headline-key.ts`) beside the page; every export is a public endpoint.
- Translate test-result and error text in the UI. Do not store English text.
- Keep what the user typed when a save is refused.
- Never put a credential, or a host taken from a server error, in UI text or logs. See "Outbound requests" in `docs/ARCHITECTURE.md`.
- Check Greek and Spanish at 375 px: the buttons wrap.
- Saving, testing and deleting a tax login go through capabilities (`lib/capabilities/areas/tax-credentials.ts`): web only, the key is in no log, audit row, error or stored answer (`__tests__/capabilities/tax-credentials.test.ts`). The check against the service runs with no transaction open. Tests stub it; never call a tax system, not its test service either.
