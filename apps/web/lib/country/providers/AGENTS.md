# Country providers (tax rules, integrations)

`apps/web/lib/country/providers/gr.ts` is the Greek provider; `apps/web/lib/country/providers/gr/tax-calculator.ts` holds `calculateGreekTax`.

## Yearly tax update (each January)

1. `gr.ts`: if the scale changed, add one entry for the new year to `GREEK_INCOME_TAX_BRACKETS_BY_YEAR`. `pickBrackets` uses the latest year at or before the tax year, so no other bracket line changes, unless a band edge moves: then check `getBracketRate` in `gr/tax-calculator.ts`.
2. `gr.ts`: add `GREEK_EFKA_<year>` (e-EFKA circular total plus `GREEK_EFKA_UNEMPLOYMENT_LEVY_MONTHLY`).
3. `gr.ts`: check `greekAdvanceRate(taxYear)`. `GREEK_CORPORATE_TAX.prepaymentRate` is not year-aware: check it too.
4. `gr.ts`: point `incomeTaxBrackets`, `socialSecurity` and `taxRules.year` at the new year. Update `describeBrackets()` and the "(2026)" label in `aiContext`. `reviewedOn` stays null until an accountant checks.
5. `gr/tax-calculator.ts`: bump `RULES_YEAR` and the EFKA table it reads (`GREEK_EFKA_2026` today). `YOUTH_BANDS_FROM_YEAR` is not bumped: it is the first year with youth bands.
6. Update `apps/web/__tests__/gr-tax-calculator.test.ts`, `apps/web/__tests__/efka-options.test.ts`, `apps/web/__tests__/tax-set-aside.test.ts`, `apps/web/__tests__/country-provider.test.ts` and the goldens (`apps/web/__tests__/assistant-eval/README.md`).

The youth bands use the age on 31 December of the tax year, never today's date.
