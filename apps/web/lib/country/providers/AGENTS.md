# Country providers (tax rules, integrations)

Greek provider facts and the tax calculator live in `packages/country-gr`: `packages/country-gr/src/provider.ts` (provider) and `packages/country-gr/src/tax-calculator.ts` (`calculateGreekTax`, exports `RULES_YEAR`, `incomeTaxBands`); `apps/web/lib/country/providers/greece.ts` only adds the myDATA parts that still live in core.

## Yearly tax update

1. Tax data is JSON in `packages/country-gr/src/tax-tables/`: one file per table (VAT, income tax, social security, corporate, advance), loaded and checked by `packages/country-gr/src/tax-tables/index.ts` with `validateTaxTable` from `@opentab/country-kit`. Each entry has `fromYear`, `toYear` (`null` = open-ended newest entry), `values`, `sources` (a non-empty list of `url` https, host in `SOURCE_HOSTS` there, `title` each) and `reviewedOn` (ISO date a person last checked the source link, not owner confirmation of the values; never in the future).
2. A new year: add an entry only when values changed; close the previous open-ended entry by setting its `toYear` to the last year it applied and give the new entry `toYear: null`. Entries starting in or before the current year keep values and source; only `toYear` and `reviewedOn` may change.
3. A tax year with no entry gives the typed result `tax_table_missing` `{table, year}`, shown translated (en, el, es: `taxProjection.tableMissing`) on the tax projection page and as `rules_not_available` in the tax set-aside tool.
4. Bump `RULES_YEAR` in `packages/country-gr/src/tax-calculator.ts` (the year the provider shows); the AI context label "(2026)" in `packages/country-gr/src/provider.ts` must follow. `taxRules.reviewedOn` in `packages/country-gr/src/provider.ts` stays null until an accountant checks.
5. Update tests: `packages/country-gr/test/tax-calculator.test.ts`, `packages/country-gr/test/tax-tables-source.test.ts`, `apps/web/__tests__/efka-options.test.ts`, `apps/web/__tests__/tax-set-aside.test.ts`, `apps/web/__tests__/country-provider.test.ts`, and the goldens (`apps/web/__tests__/assistant-eval/README.md`).

Youth bands use the age on 31 December of the tax year, never today's date.

EU countries without a country package take their standard rate from `packages/country-kit/src/tax-tables/eu-vat.json` (`euProvider`).
A package for that country replaces the EU fallback entirely.
When a rate changes, close the old entry with `toYear` and add a new entry with its own source.
