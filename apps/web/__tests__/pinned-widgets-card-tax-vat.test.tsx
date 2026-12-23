// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { PinnedWidgets } from "../components/dashboard/pinned-widgets";
import type { PinnedWidget } from "../lib/dashboard-widgets";

function show(
  widgets: PinnedWidget[],
  locale = "en",
  messages: typeof en = en,
) {
  render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <PinnedWidgets widgets={widgets} chatEnabled />
    </NextIntlClientProvider>,
  );
}

const taxOk = (
  fallbackYear: number | null,
  startYearMissing = false,
): PinnedWidget => ({
  id: "tax",
  state: "ok",
  currency: "EUR",
  setAside: 4321,
  fallbackYear,
  startYearMissing,
  lastSynced: null,
  timeZone: "UTC",
});

describe("PinnedWidgets, tax and VAT", () => {
  afterEach(cleanup);

  it("a VAT credit shows the amount without a sign, the period and that it is open", () => {
    show([
      {
        id: "vat",
        state: "ok",
        currency: "EUR",
        netPayable: -120.5,
        direction: "credit",
        periodStart: "2026-04-01",
        periodEnd: "2026-06-30",
        periodComplete: false,
        carryForward: true,
        lastSynced: null,
        timeZone: "UTC",
      },
    ]);
    expect(screen.getByText(/Credit for/)).toBeTruthy();
    expect(screen.getByText("Period still open")).toBeTruthy();
    expect(screen.getByText(/Credit carried forward/)).toBeTruthy();
    expect(screen.getByTestId("kpi-value").textContent).not.toContain("-");
  });

  it("the tax widget says the full advance is assumed only when no start year is set", () => {
    show([taxOk(null, true)]);
    expect(screen.getByText(/full advance is assumed/)).toBeTruthy();
    cleanup();
    show([taxOk(null)]);
    expect(screen.queryByText(/full advance is assumed/)).toBeNull();
  });

  it("the tax widget says Estimate", () => {
    show([
      {
        id: "tax",
        state: "ok",
        currency: "EUR",
        setAside: 4321,
        fallbackYear: null,
        startYearMissing: false,
        lastSynced: null,
        timeZone: "UTC",
      },
    ]);
    expect(screen.getByText(/^Estimate, year to date/)).toBeTruthy();
    expect(screen.getByText(/not reviewed by an accountant/)).toBeTruthy();
  });

  it("rules from the current year show no fallback line", () => {
    show([taxOk(null)]);
    expect(screen.getByTestId("widget-tax").textContent).not.toMatch(
      /Based on \S*\s*tax rules/,
    );
  });

  it.each([
    ["en", en, "Based on 2026 tax rules"],
    ["el", el, "Με βάση τους φορολογικούς κανόνες του 2026"],
    ["es", es, "Basado en reglas fiscales de 2026"],
  ])("older rules show the year in %s", (locale, messages, text) => {
    show([taxOk(2026)], locale, messages as typeof en);
    expect(screen.getByTestId("widget-tax").textContent).toContain(text);
  });

  it("setup states give the reason and a link to settings, with no number", () => {
    show([
      {
        id: "vat",
        state: "needs_setup",
        reason: "not_vat_registered",
        href: "/settings/organisation",
      },
      {
        id: "tax",
        state: "needs_setup",
        reason: "tax_profile_missing",
        href: "/settings/organisation",
      },
    ]);
    expect(screen.getByText(/not set as VAT registered/)).toBeTruthy();
    expect(screen.getByText(/Add your tax profile/)).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Open settings" });
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute("href")).toBe("/settings/organisation");
    expect(screen.queryByTestId("kpi-value")).toBeNull();
  });

  it("an unavailable widget says so", () => {
    show([{ id: "tax", state: "unavailable", reason: "currency" }]);
    expect(screen.getByText(/needs your books in euro/)).toBeTruthy();
  });
});
