---
name: applying-design-system
description: Applies the OpenTab design system when writing or reviewing any UI or styling code in apps/web. Use whenever the task touches colours, Tailwind classes, buttons, cards, status badges or chips, icons, dark/light theme, borders or dividers, or user-facing copy such as i18n strings, toasts and error messages. Make sure to use it before adding or editing any component, page or message file, even for a small tweak like a new chip colour or a one-line label.
---

# Applying the OpenTab design system

`docs/DESIGN.md` holds the reference values and the full rationale. Read the section you need there. This skill is the checklist and the pitfalls. Where code and docs disagree, trust the code.

## Before writing styling

1. Find the token in `apps/web/app/globals.css`. Tokens are Tailwind v4 CSS variables in the `@theme` block. Dark values are the defaults and the light palette overrides them under `html:not(.dark)`.
2. Look for an existing component in `apps/web/components/ui/` (Button, Badge, Card, Select, Combobox, DatePicker, Checkbox, Switch, Sonner) before hand-rolling markup. For form controls follow the adding-ui-component skill.
3. Copy the closest existing screen under `apps/web/app/(app)/` rather than inventing a new pattern.

## Colour

- Use semantic token classes (`bg-surface-container`, `text-on-surface`, `text-primary`). Never `bg-[#...]`, raw hex in JSX, or raw palette classes like `amber-*`. Hardcoded values do not switch with the theme.
- Hex values live only in `globals.css`. `pnpm lint` fails on arbitrary hex, raw palette classes and `btn-gradient` in `className` and `cn()` (`opentab-design/no-hardcoded-colors`).
- Inline `style={{}}` is only for values computed at runtime. See `docs/CONVENTIONS.md` "No Inline Styles".
- Chips and status badges: take the pair from the "Status chip canonical mapping" table in `docs/DESIGN.md`. Do not invent pairs.
- Soft caution (partial, paused, myDATA pending) uses the `warning` token. Hard danger (overdue, rejected) uses `tertiary`. Inline form-error banners use `error`. Do not swap these roles.
- Pair `bg-secondary-container` with `text-on-secondary-container`. `text-secondary` can render invisible in dark mode.
- No blue anywhere. Emerald primary owns interactive colour.

## Surfaces, borders, buttons

- No-Line Rule: do not separate sections with borders, `<hr>` or dividers. Use a tonal step (one surface level up, never two) or whitespace. The only exception is the ghost border `border-outline-variant/15` on floating glass overlays and the sidebar edge.
- No box shadows for elevation. Raise a surface by moving one token step.
- One solid emerald primary CTA per page region. The default Button variant (`bg-primary`) already does this.
- Do not use `.btn-gradient` in new code. It is reserved. Some older forms still use it (for example `apps/web/app/(app)/settings/general/general-form.tsx`); do not copy them, and do not remove them unless asked.
- Destructive actions use `tertiary-container` with `on-tertiary-container` and need a confirm step.

## Icons

- Use `lucide-react`. Do not add another icon set.
- Sizes: `size-5` for sidebar and nav, `size-4` for inline icons in buttons, inputs and cells. `SidebarMenuButton` pins descendant SVGs to `size-5` via a descendant selector, so `h-5 w-5` on the icon will not win.

## Copy

- No em-dashes in anything a user reads: `apps/web/messages/*.json`, JSX strings, toasts, placeholders. Use a comma, colon or period, or split the sentence. Never replace with `--` or `-`. Code comments and docs are exempt.
- Every user-facing string goes through next-intl: follow the adding-i18n-strings skill.
- Active voice, no filler such as "simply", "just", "please note". Rules and localisation notes are in `docs/DESIGN.md` "Voice & Tone".

## Verify

1. Check the screen in both themes. Dark is the default; light is the absence of the `dark` class on `<html>`. Switch under Settings > Appearance, or toggle the class in devtools. Watch contrast on chips and muted text.
2. Grep your added lines for stragglers (run `git add -N <file>` first for new files so they show in the diff):
   `git diff -U0 main -- apps/web ':!apps/web/app/globals.css' | grep -E '^\+[^+]' | grep -nE '#[0-9a-fA-F]{6}|—|amber-|blue-|btn-gradient'`
   Expect no hits, except `—` in code comments.
3. Run `pnpm lint` and `cd apps/web && npx tsc --noEmit`.
4. If you introduce a new design decision (new chip, new token), update `docs/DESIGN.md` in the same change.
