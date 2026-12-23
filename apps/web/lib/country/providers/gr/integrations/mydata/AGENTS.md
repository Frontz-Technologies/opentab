# myDATA integration

Client, XML, retry and transport for the AADE API. The settings UI is in `app/(app)/settings/integrations/mydata/`.

- Send every call through `safeFetch`, with the base URL from `base-url.ts` and `allowListedHosts: true`. Without that option a listed override is refused; a raw `fetch` skips every check.
- Let a call that gets no answer throw `MyDataTransportError` with its fixed code (`packages/country-gr/src/mydata/transport-error.ts`). Store and show the code only: the host and the original text can leak.
- Treat a send with no coded reply as unclear, not failed. Retry asks `findSent` first (`apps/web/lib/country/retry-check.ts`), so an invoice is not sent twice.
- Keep sync cursor changes in `inbound/cursor-advance.ts`. A manual run moves the baseline back below the smallest MARK that gave up, so nothing is skipped for good.
- Count a sync only while its credential exists and is active; tool status reads the same rule (`lib/capabilities/areas/insights/connector-status.ts`).
- Use fictional companies and VAT numbers in tests.
