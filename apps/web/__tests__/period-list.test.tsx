// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

const h = vi.hoisted(() => ({ close: vi.fn(), reopen: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/settings/periods/actions", () => ({
  closeFiscalPeriod: h.close,
  reopenFiscalPeriod: h.reopen,
}));

import { PeriodList } from "@/app/(app)/settings/periods/period-list";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const january = {
  id: "p1",
  startsOn: "2026-01-01",
  endsOn: "2026-01-31",
  closed: true,
  closedAt: "2026-02-03T10:00:00.000Z",
  closedBy: "Maria",
  reopenedAt: null,
  reopenedBy: null,
};
const reopened = {
  ...january,
  closed: false,
  reopenedAt: "2026-02-05T10:00:00.000Z",
  reopenedBy: "Nikos",
};

const list = (periods: (typeof january | typeof reopened)[]) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <PeriodList
      periods={periods}
      dateFormat="DD/MM/YYYY"
      timeZone="UTC"
      today="2026-12-30"
    />
  </NextIntlClientProvider>
);
const button = (name: string) => screen.getByRole("button", { name });
const row = () => screen.getByRole("listitem");

describe("the periods list", () => {
  it("says who closed a period and when, and after a reopen both", () => {
    const view = render(list([january]));
    expect(row().textContent).toContain("Closed by Maria on 03/02/2026");
    expect(row().textContent).not.toContain("Reopened");

    view.rerender(list([reopened]));
    expect(row().textContent).toContain("Closed by Maria on 03/02/2026");
    expect(row().textContent).toContain("Reopened by Nikos on 05/02/2026");
  });

  it("puts the focus back on the button after a cancel", async () => {
    render(list([january]));
    button("Reopen").focus();
    fireEvent.click(button("Reopen"));
    fireEvent.click(button("Cancel"));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(button("Reopen")),
    );
  });

  it("puts the focus on the row it reopened", async () => {
    h.reopen.mockResolvedValue({ ok: true, data: reopened });
    render(list([january]));
    fireEvent.click(button("Reopen"));
    fireEvent.click(button("Reopen period"));
    await vi.waitFor(() => expect(document.activeElement).toBe(row()));
  });

  it("puts the focus on the new row, which arrives after the close", async () => {
    h.close.mockResolvedValue({ ok: true, data: january });
    const view = render(list([]));
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2026-01-01" },
    });
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "2026-01-31" },
    });
    fireEvent.click(button("Close period"));
    fireEvent.click(screen.getAllByRole("button", { name: "Close period" })[0]);
    await vi.waitFor(() => expect(h.close).toHaveBeenCalled());
    view.rerender(list([january]));
    await vi.waitFor(() => expect(document.activeElement).toBe(row()));
  });
});

it.each(["en", "el", "es"])(
  "names expenses among what a closed period stops (%s)",
  async (locale) => {
    const text = (await import(`../messages/${locale}.json`)).default
      .settingsPeriods as Record<string, string>;
    const expense = { en: /expense/i, el: /δαπ[άα]ν/i, es: /gasto/i }[locale]!;
    for (const key of ["description", "stillPossible", "reopenIntro"]) {
      expect(text[key]).toMatch(expense);
    }
    expect(text.lockedExpenses).toMatch(expense);
    expect(JSON.stringify(text)).not.toMatch(
      /not covered|δεν καλύπτ|no (están|se) (cubiert|incluy)/i,
    );
  },
);

it("lists expenses in the dialog that closes a period", () => {
  render(list([]));
  fireEvent.change(screen.getByLabelText("From"), {
    target: { value: "2026-01-01" },
  });
  fireEvent.change(screen.getByLabelText("To"), {
    target: { value: "2026-01-31" },
  });
  fireEvent.click(button("Close period"));

  expect(screen.getByRole("dialog").textContent).toContain(
    "add, change or delete expenses and supplier credit notes dated in this period",
  );
});
