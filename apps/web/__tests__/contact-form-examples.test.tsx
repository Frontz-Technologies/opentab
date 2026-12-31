// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// jsdom shims for browser globals consumed by Base UI / cmdk.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (
  typeof Element !== "undefined" &&
  !(Element.prototype as unknown as { scrollIntoView?: () => void })
    .scrollIntoView
) {
  (
    Element.prototype as unknown as { scrollIntoView: () => void }
  ).scrollIntoView = () => {};
}

vi.mock("../app/(app)/settings/organisation/actions", () => ({
  updateCompanySettings: vi.fn(),
}));

import { ContactDefaultsSection } from "../app/(app)/contacts/new/contact-defaults-section";
import { ContactVatSection } from "../app/(app)/contacts/new/contact-vat-section";
import { CompanyForm } from "../app/(app)/settings/organisation/company-form";

const wrap = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

function renderDefaults(defaultCurrency: string) {
  const onDefaultCurrencyChange = vi.fn();
  render(
    wrap(
      <ContactDefaultsSection
        defaultCurrency={defaultCurrency}
        onDefaultCurrencyChange={onDefaultCurrencyChange}
        defaultLanguage=""
        onDefaultLanguageChange={() => {}}
      />,
    ),
  );
  return { onDefaultCurrencyChange };
}

// The currency picker is the first picker control of the "Default currency"
// field. Accept both trigger shapes: the Base UI combobox trigger is a
// <button> with aria-haspopup="listbox" (currency-combobox.test.tsx pattern),
// while a Radix Select trigger carries role="combobox".
const getFirstPickerTrigger = (): HTMLElement =>
  screen.queryAllByRole("button", { expanded: false })[0] ??
  (screen.getAllByRole("combobox")[0] as HTMLElement);

const companyInitialData = {
  name: "Acme",
  defaultCurrency: "EUR",
  fiscalYearStart: 1,
  taxId: "",
  taxAuthority: "",
  country: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  postalCode: "",
  region: "",
  phone: "",
  email: "",
  vatStatus: "auto",
  vatPeriod: "unset",
  entityType: "unset",
  efkaCategory: "unset",
  businessStartYear: "",
  formedByConversionOrMerger: "no",
} as const;

describe("ContactDefaultsSection currency picker", () => {
  afterEach(cleanup);

  it("offers Swedish Krona and calls onDefaultCurrencyChange with SEK", async () => {
    const { onDefaultCurrencyChange } = renderDefaults("");
    fireEvent.click(getFirstPickerTrigger());
    const sekOption = await screen.findByText(/SEK — Swedish Krona/);
    fireEvent.click(sekOption);
    expect(onDefaultCurrencyChange).toHaveBeenCalledWith("SEK");
  });

  it("shows the current currency in the hidden defaultCurrency input", () => {
    renderDefaults("SEK");
    expect(
      document.querySelector<HTMLInputElement>('input[name="defaultCurrency"]')!
        .value,
    ).toBe("SEK");
    cleanup();
    renderDefaults("");
    expect(
      document.querySelector<HTMLInputElement>('input[name="defaultCurrency"]')!
        .value,
    ).toBe("");
  });
});

describe("ContactVatSection placeholder", () => {
  afterEach(cleanup);

  it("has no placeholder on the vatNumber input", () => {
    render(
      wrap(
        <ContactVatSection
          vatValue=""
          onVatChange={() => {}}
          lookupPending={false}
          onLookup={() => {}}
          arGemi=""
          taxOffice=""
          onTaxOfficeChange={() => {}}
          orgCountryCode="SE"
        />,
      ),
    );
    expect(
      document
        .querySelector<HTMLInputElement>('input[name="vatNumber"]')!
        .hasAttribute("placeholder"),
    ).toBe(false);
  });
});

describe("CompanyForm tax examples", () => {
  afterEach(cleanup);

  it("has no placeholder on taxId and taxAuthority and no example VAT text", () => {
    render(
      wrap(
        <CompanyForm
          efkaOptions={null}
          currencyLocked={false}
          initialData={companyInitialData}
        />,
      ),
    );
    const taxId = document.querySelector<HTMLInputElement>(
      'input[name="taxId"]',
    )!;
    const taxAuthority = document.querySelector<HTMLInputElement>(
      'input[name="taxAuthority"]',
    )!;
    expect(taxId.hasAttribute("placeholder")).toBe(false);
    expect(taxAuthority.hasAttribute("placeholder")).toBe(false);
    expect(document.body.textContent).not.toContain("EL123456789");
  });
});
