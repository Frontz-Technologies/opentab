// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("../app/(app)/settings/organisation/actions", () => ({
  updateCompanySettings: vi.fn(),
}));

import { CompanyForm } from "../app/(app)/settings/organisation/company-form";
import { ContactCompanySection } from "../app/(app)/contacts/new/contact-company-section";

const initialData = {
  name: "Acme",
  defaultCurrency: "EUR",
  timeZone: "UTC",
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

describe("phone input placeholder examples", () => {
  afterEach(cleanup);

  it("ContactCompanySection phone input has no placeholder", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ContactCompanySection companyValue="Acme" onCompanyChange={() => {}} />
      </NextIntlClientProvider>,
    );
    const input = document.querySelector<HTMLInputElement>(
      'input[name="phone"]',
    )!;
    expect(input.getAttribute("placeholder")).toBeNull();
  });

  it("CompanyForm phone input has no placeholder", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <CompanyForm
          efkaOptions={null}
          currencyLocked={false}
          initialData={initialData}
        />
      </NextIntlClientProvider>,
    );
    const input = document.querySelector<HTMLInputElement>(
      'input[name="phone"]',
    )!;
    expect(input.getAttribute("placeholder")).toBeNull();
  });
});
