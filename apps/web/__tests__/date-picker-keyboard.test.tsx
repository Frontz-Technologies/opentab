// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { DateField } from "../components/forms/date-field";
import { DatePicker } from "../components/ui/date-picker";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";

afterEach(cleanup);

const MESSAGES = {
  en: en.common,
  el: el.common,
  es: es.common,
} as const;

function setup(
  value: Date | undefined,
  locale: "en" | "el" | "es" = "en",
  clearable = false,
) {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={{ common: MESSAGES[locale] }}
    >
      <DatePicker
        value={value}
        onChange={onChange}
        ariaLabel="Issue date"
        clearable={clearable}
      />
    </NextIntlClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: /^Issue date/ });
  return { onChange, user, trigger };
}

async function openWithKeyboard(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
) {
  trigger.focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("grid");
}

describe("DatePicker keyboard", () => {
  it("AC-1: opening focuses the selected day", async () => {
    const { user, trigger } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-day")).toBe(
        new Date(2026, 5, 15).toLocaleDateString("en"),
      ),
    );
  });

  it("AC-1: with no date, opening focuses today", async () => {
    const { user, trigger } = setup(undefined);
    await openWithKeyboard(user, trigger);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-day")).toBe(
        new Date().toLocaleDateString("en"),
      ),
    );
  });

  it("AC-2: arrows and page keys move focus, Enter picks and closes", async () => {
    const { user, trigger, onChange } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    const focusedDay = () => document.activeElement?.getAttribute("data-day");
    const day = (y: number, m: number, d: number) =>
      new Date(y, m, d).toLocaleDateString("en");
    await waitFor(() => expect(focusedDay()).toBe(day(2026, 5, 15)));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(focusedDay()).toBe(day(2026, 5, 16)));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(focusedDay()).toBe(day(2026, 5, 23)));
    await user.keyboard("{PageDown}");
    await waitFor(() => expect(focusedDay()).toBe(day(2026, 6, 23)));
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual(new Date(2026, 6, 23));
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
  });

  it("AC-2: Escape closes without a change", async () => {
    const { user, trigger, onChange } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    await user.keyboard("{ArrowRight}{Escape}");
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("AC-3: Enter on the selected day keeps the date", async () => {
    const { user, trigger, onChange } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith(new Date(2026, 5, 15));
    expect(onChange).not.toHaveBeenCalledWith(undefined);
  });

  it("AC-4: a day is announced with weekday and month in the user's language", async () => {
    const { user, trigger } = setup(new Date(2026, 5, 15), "el");
    await openWithKeyboard(user, trigger);
    const label = document.activeElement?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/Δευτέρα/);
    expect(label).toMatch(/Ιουνίου/);
  });

  it("AC-5: after closing, focus is back on the field", async () => {
    const { user, trigger } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("U-1: a clearable field has a Clear button that empties it and returns focus", async () => {
    const { user, trigger, onChange } = setup(
      new Date(2026, 5, 15),
      "en",
      true,
    );
    await openWithKeyboard(user, trigger);
    await user.tab();
    expect(document.activeElement?.textContent).toBe(en.common.clearDate);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(screen.queryByRole("grid")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("U-1: a required field has no Clear button", async () => {
    const { user, trigger } = setup(new Date(2026, 5, 15));
    await openWithKeyboard(user, trigger);
    expect(screen.queryByText(en.common.clearDate)).toBeNull();
  });

  it("U-1: the required date field of invoices and quotes has no Clear button", async () => {
    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={{ common: MESSAGES.en }}>
        <DateField
          value="2026-06-15"
          onChange={vi.fn()}
          label="Issue date"
          errorId="issue-date-error"
        />
      </NextIntlClientProvider>,
    );
    await openWithKeyboard(
      user,
      screen.getByRole("button", { name: /^Issue date/ }),
    );
    expect(screen.queryByText(en.common.clearDate)).toBeNull();
  });

  it("U-1: no Clear button while the field is empty", async () => {
    const { user, trigger } = setup(undefined, "en", true);
    await openWithKeyboard(user, trigger);
    expect(screen.queryByText(en.common.clearDate)).toBeNull();
  });

  it.each([
    [
      "en",
      "Today, ",
      ", selected",
      "Go to the Previous Month",
      "Go to the Next Month",
    ],
    [
      "el",
      "Σήμερα, ",
      ", επιλεγμένο",
      "Μετάβαση στον προηγούμενο μήνα",
      "Μετάβαση στον επόμενο μήνα",
    ],
    [
      "es",
      "Hoy, ",
      ", seleccionado",
      "Ir al mes anterior",
      "Ir al mes siguiente",
    ],
  ] as const)(
    "U-2: %s labels for today, selected and the month buttons",
    async (locale, today, selected, prev, next) => {
      const now = new Date();
      const { user, trigger } = setup(now, locale);
      await openWithKeyboard(user, trigger);
      const label = document.activeElement?.getAttribute("aria-label") ?? "";
      expect(label.startsWith(today)).toBe(true);
      expect(label.endsWith(selected)).toBe(true);
      expect(screen.getByRole("button", { name: prev })).toBeTruthy();
      expect(screen.getByRole("button", { name: next })).toBeTruthy();
    },
  );

  it("U-3: the field is named with its chosen date", () => {
    const { trigger } = setup(new Date(2026, 5, 15));
    expect(trigger.getAttribute("aria-label")).toBe("Issue date, 2026-06-15");
  });

  it("U-3: an empty field is named by its label only", () => {
    const { trigger } = setup(undefined);
    expect(trigger.getAttribute("aria-label")).toBe("Issue date");
  });

  it.each([
    ["app/(app)/invoices/new/invoice-form.tsx", "dueDate", true],
    ["app/(app)/quotes/new/quote-form.tsx", "validUntil", true],
    ["app/(app)/credit-notes/new/credit-note-form.tsx", "issueDate", false],
    ["app/(app)/expenses/new/expense-form.tsx", "paymentDate", true],
    ["app/(app)/expenses/new/expense-form.tsx", "expenseDate", true],
    [
      "app/(app)/expenses/[id]/edit/expense-edit-sections.tsx",
      "paymentDate",
      true,
    ],
    [
      "app/(app)/expenses/[id]/edit/expense-edit-sections.tsx",
      "expenseDate",
      false,
    ],
    ["app/(app)/documents/documents-filters.tsx", "from", true],
    ["app/(app)/documents/documents-filters.tsx", "to", true],
  ] as const)("U-1: %s %s clearable=%s", (file, field, clearable) => {
    const src = readFileSync(resolve(__dirname, "..", file), "utf8");
    const blocks = src.split("<DatePicker").slice(1);
    const block = blocks.find(
      (b) =>
        b.slice(0, b.indexOf("/>")).includes(`("${field}")`) ||
        b.slice(0, b.indexOf("/>")).includes(`name="${field}"`),
    );
    expect(block, field).toBeDefined();
    expect(block!.slice(0, block!.indexOf("/>")).includes("clearable")).toBe(
      clearable,
    );
  });
});
