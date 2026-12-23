import { describe, expect, it } from "vitest";
import { buildTaxWidget, buildVatWidget } from "../lib/dashboard-widgets/build";

const meta = {
  currency: "EUR",
  timeZone: "Europe/Athens",
  lastSynced: null as string | null,
};

const vat = (over: Record<string, unknown> = {}) => ({
  status: "ok",
  period: { start: "2026-04-01", end: "2026-06-30", complete: false },
  figures: { netPayable: -120.5, direction: "credit" },
  meta: {
    ...meta,
    caveats: [{ code: "carry_forward_not_modelled" }],
  },
  ...over,
});

describe("buildVatWidget", () => {
  it("copies the period and the net amount", () => {
    expect(buildVatWidget(vat())).toEqual({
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
      timeZone: "Europe/Athens",
    });
  });

  it("not VAT registered asks for the setting and shows no figure", () => {
    expect(
      buildVatWidget(vat({ status: "not_vat_registered", figures: null })),
    ).toEqual({
      id: "vat",
      state: "needs_setup",
      reason: "not_vat_registered",
      href: "/settings/organisation",
    });
  });

  it("an unsupported country is unavailable", () => {
    expect(
      buildVatWidget(vat({ status: "unsupported_country", figures: null })),
    ).toEqual({ id: "vat", state: "unavailable", reason: "unsupported" });
  });

  it.each([null, vat({ figures: null }), vat({ period: {} })])(
    "an unreadable result is an error card (%j)",
    (bad) => {
      expect(buildVatWidget(bad)).toEqual({ id: "vat", state: "error" });
    },
  );
});

const tax = (over: Record<string, unknown> = {}) => ({
  status: "ok",
  scenarios: { yearToDate: { setAsideNow: 4321 } },
  rules: { year: 2026, fallback: false },
  meta: { ...meta, caveats: [] as { code: string }[] },
  ...over,
});

describe("buildTaxWidget", () => {
  it("takes the year-to-date set-aside", () => {
    expect(buildTaxWidget(tax())).toMatchObject({
      id: "tax",
      state: "ok",
      setAside: 4321,
    });
  });

  it("a fallback rules year reaches the widget", () => {
    expect(
      buildTaxWidget(tax({ rules: { year: 2026, fallback: true } })),
    ).toMatchObject({ fallbackYear: 2026 });
  });

  it("the start-year caveat reaches the widget, and only that caveat", () => {
    const withCaveat = (code: string) =>
      tax({ meta: { ...meta, caveats: [{ code }] } });
    expect(buildTaxWidget(withCaveat("tax_start_year_not_set"))).toMatchObject({
      startYearMissing: true,
    });
    expect(
      buildTaxWidget(withCaveat("tax_first_year_advance_halved")),
    ).toMatchObject({ startYearMissing: false });
    expect(buildTaxWidget(tax())).toMatchObject({ startYearMissing: false });
  });

  it("rules from the current year give no fallback year", () => {
    expect(buildTaxWidget(tax())).toMatchObject({ fallbackYear: null });
  });

  it("no rules ignores the year and stays unavailable", () => {
    expect(
      buildTaxWidget(
        tax({
          status: "rules_not_available",
          scenarios: null,
          rules: { year: null, fallback: false },
        }),
      ),
    ).toEqual({ id: "tax", state: "unavailable", reason: "no_rules" });
  });

  it("a result without rules is an error card", () => {
    const { rules, ...rest } = tax();
    void rules;
    expect(buildTaxWidget(rest)).toEqual({ id: "tax", state: "error" });
  });

  it("a missing tax profile asks for it and shows no figure", () => {
    expect(
      buildTaxWidget(tax({ status: "needs_settings", scenarios: null })),
    ).toEqual({
      id: "tax",
      state: "needs_setup",
      reason: "tax_profile_missing",
      href: "/settings/organisation",
    });
  });

  it.each([
    ["entity_not_supported", "entity"],
    ["rules_not_available", "no_rules"],
    ["currency_not_supported", "currency"],
    ["unsupported_country", "unsupported"],
  ])(
    "%s is unavailable with its own reason, never a number",
    (status, reason) => {
      expect(buildTaxWidget(tax({ status, scenarios: null }))).toEqual({
        id: "tax",
        state: "unavailable",
        reason,
      });
    },
  );

  it.each([null, tax({ scenarios: null }), tax({ status: "other" })])(
    "an unreadable result is an error card (%j)",
    (bad) => {
      expect(buildTaxWidget(bad)).toEqual({ id: "tax", state: "error" });
    },
  );
});
