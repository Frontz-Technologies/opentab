// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { DatePicker } from "../components/ui/date-picker";

afterEach(cleanup);

function setup(value: Date | undefined, locale = "en") {
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={{ common: { pickDate: "Pick" } }}
    >
      <DatePicker value={value} onChange={onChange} ariaLabel="Issue date" />
    </NextIntlClientProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Issue date" });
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
});
