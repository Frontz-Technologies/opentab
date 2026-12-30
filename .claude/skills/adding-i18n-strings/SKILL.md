---
name: adding-i18n-strings
description: Adds or changes user-visible text in OpenTab with next-intl, keeping the en, el and es message files in sync. Use whenever you write or edit any text a user can see or hear - labels, buttons, headings, toasts, error and validation messages, placeholders, empty states, loading text ("Saving..."), aria-labels, tooltips, dialog copy - even if the user does not mention i18n or translations.
---

# Adding i18n strings

Every user-visible string goes through `next-intl`. A key missing from one locale renders as a raw `namespace.key` at runtime, so all locales change together. Full rules: [docs/CONVENTIONS.md](../../../docs/CONVENTIONS.md) (section "Internationalisation").

## Steps

1. Pick the namespace: the feature's existing top-level key in `apps/web/messages/en.json` (e.g. `contacts`, `invoices`, `expenses`). Reuse `common` for generic strings (check it first). Match the casing of neighbouring keys.
2. Add the key to **every** file in `apps/web/messages/` with identical nesting. The supported locales are listed in `apps/web/i18n/request.ts` (`VALID_LOCALES`); if that list grows, so does your file set.
3. Use it in code:
   - Server component or server code: `const t = await getTranslations("ns")` from `next-intl/server`.
   - Client component (`"use client"`): `const t = useTranslations("ns")` from `next-intl`.
4. Run `pnpm test`. `apps/web/__tests__/i18n-messages.repo.test.ts` fails on missing keys, em-dashes and mismatched `{placeholders}`. The parity check below is a quicker check of keys only. Fix anything it reports for your keys.

## Easy-to-miss strings

Translate these too, not just visible labels:

- Loading and pending text (`"Saving..."`), button states
- Placeholders and `aria-label` / `title` attributes (e.g. `aria-label={t("send")}`)
- Empty states and table headers
- Toast messages and validation/error messages, including ones raised in client forms
- Counts: use ICU plurals, e.g. `{count, plural, =0 {...} one {# ...} other {# ...}}`, instead of building plurals in code

## Writing the translations

Follow the "Localisation notes" in [docs/DESIGN.md](../../../docs/DESIGN.md): Greek uses `«»` quotes and `;` as the question mark; Spanish keeps both `¿` and `?`. Translate the rhythm, not the punctuation structure one-to-one. Keep placeholders such as `{count}` and `{name}` byte-identical across locales.

## Parity check

Run from the repo root. It prints `<locale> missing <key>` for every key present in one locale but absent from another, and nothing when all files match.

```bash
node -e 'const fs=require("fs"),d="apps/web/messages/",f=(o,p="")=>Object.entries(o).flatMap(([k,v])=>v&&typeof v=="object"?f(v,p+k+"."):[p+k]),L=fs.readdirSync(d).filter(n=>n.endsWith(".json")).map(n=>[n.slice(0,-5),new Set(f(JSON.parse(fs.readFileSync(d+n,"utf8"))))]);for(const[l,s]of L)for(const[m,t]of L)if(l!=m)for(const k of s)if(!t.has(k))console.log(m+" missing "+k)'
```

A key missing from one locale prints once per locale that has it, so duplicate lines are expected. Also confirm the JSON still parses, then run `pnpm test`.
