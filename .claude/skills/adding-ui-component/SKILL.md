---
name: adding-ui-component
description: Add or modify shadcn/ui components in apps/web/components/ui/ and build form controls (Select, Combobox, DatePicker, Checkbox, Switch, Button-as-link). Use whenever the user adds a shadcn component, runs `shadcn add`, edits a file in components/ui, restyles a primitive, builds or edits a form field, dropdown, date picker, or checkbox, or hits Select/SelectItem value errors, Button asChild errors, or FormData not receiving a control's value. Use it even if the user only says "add a dropdown" or "make this a link button".
---

# Adding or changing a UI component

`pnpm lint` fails on native `<select>` and `<input type="date|checkbox">` outside `components/ui/` (`opentab-forms/no-native-form-controls`).

Components in `apps/web/components/ui/` are owned by this repo, not upstream dependencies. Edit them freely (see `docs/CONVENTIONS.md`, "shadcn Customisation"). For colours, surfaces and tokens, follow the applying-design-system skill.

## Adding a shadcn component

1. Run from `apps/web/` (config lives in `apps/web/components.json`):
   `pnpm dlx shadcn@latest add <component>`
2. The component lands in `apps/web/components/ui/` (alias `@/components/ui`). Icons are lucide.
3. Restyle it to design tokens. Compare with a sibling such as `input.tsx` or `select.tsx` for the established look.
4. Do not re-run `add` on an existing file without checking the diff. Existing primitives are customised, and the CLI overwrites them. `select.tsx` reads trigger labels from its `SelectItem` elements, which a regenerated version would lose.
5. Wrap any user-facing text in next-intl strings; no hardcoded English (`apps/web/messages/en.json`).

The primitives here are built on `@base-ui/react` (for example `button.tsx`, and `PopoverTrigger render={...}` in `date-picker.tsx`). Do not assume Radix props like `asChild`; check the file you are using.

## Pick the right form primitive

Do not introduce native `<select>`, `<input type="date">` or `<input type="checkbox">`. Use the table in `docs/DESIGN.md` ("Form primitives"):

- Few short options: `Select` (`components/ui/select.tsx`)
- Long or searchable list: `Combobox` (`components/ui/combobox.tsx`)
- Single date / range: `DatePicker`, `DateRangePicker`
- Boolean form field: `Checkbox`; settings toggle: `Switch`

Hidden `<input type="hidden">` is the one allowed native input (see next section).

## Keep FormData working

Server actions often read `FormData`, but these controls are not native inputs. Render a hidden mirror with the field name:

- `DatePicker` takes a `name` prop and renders the hidden input itself.
- For a bare `Checkbox`, use `FormCheckbox` (`components/ui/form-checkbox.tsx`). It emits `"on"` when checked and `""` when unchecked, so `formData.get(name) === "on"` works.
- For other controls, add `<input type="hidden" name="..." value={...} />` next to them.

Many forms build the payload from React state instead; check how the form you are editing submits before adding mirrors.

## Gotchas

- **Checkbox**: `onCheckedChange` yields `boolean | "indeterminate"`. Coerce when feeding a boolean setter: `onCheckedChange={(v) => setX(v === true)}`.
- **Select values must be strings**: `SelectItem value` is typed `string`, so coerce numbers: `value={String(vr.rate)}`. This only fails in `tsc`/Next build, not lint or Vitest.
- **SelectItem inline**: the trigger label comes from the `SelectItem` elements under `Select`. Do not wrap `SelectItem` in another component.
- **No empty SelectItem value**: never render `<SelectItem value="">`. For an optional field pass `value={state || undefined}` so the placeholder shows. For a "none/skip" choice use a sentinel (for example `SKIP_VALUE = "__skip__"` in `components/import/mapping-panel.tsx`), keep the Select controlled by defaulting to the sentinel, and map it back to `null` in `onValueChange`. Make sure the trigger shows a localised label, not the raw sentinel.
- **Button has no `asChild`**: `Button` wraps `@base-ui/react/button`. For navigation wrap it: `<Link href="..."><Button>...</Button></Link>`.
- **Calendar locale**: `Calendar` picks the date-fns locale from the active next-intl locale. When adding a locale, extend the map at the top of `components/ui/calendar.tsx` rather than passing `locale` at call sites.
- **Pure-input components**: when extending native input props (see `money-input.tsx`), `Omit` props whose types your inner component narrows (for example `defaultValue`), or CI `tsc` fails.

## Tests

Add a Vitest test when the component has logic (toggling, formatting, hidden-input values). Component tests live in `apps/web/__tests__/<name>.test.tsx` (the Vitest include glob only matches `__tests__/`). Start the file with `// @vitest-environment jsdom`, render with `@testing-library/react`, and wrap in `NextIntlClientProvider` if the component uses `useTranslations`. Use `__tests__/password-input.test.tsx` as the template.

## Verify

- `pnpm test`
- `cd apps/web && npx tsc --noEmit` (catches the Select/Button type issues above)
- `pnpm lint`
- For visible changes, check the component in both dark and light themes in the running app.
