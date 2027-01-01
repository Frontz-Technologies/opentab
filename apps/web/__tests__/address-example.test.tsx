// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("../app/(app)/settings/organisation/actions", () => ({
  updateCompanySettings: vi.fn(),
}));

import { CompanyForm } from "../app/(app)/settings/organisation/company-form";
import { ContactAddressSection } from "../app/(app)/contacts/new/contact-address-section";

afterEach(cleanup);

const placeholders = () =>
  ["city", "postalCode"].map((name) =>
    document
      .querySelector(`input[name="${name}"]`)!
      .getAttribute("placeholder"),
  );

describe("address examples of one country", () => {
  it("the contact form has none", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ContactAddressSection
          city=""
          postalCode=""
          addressLine1=""
          onCityChange={() => {}}
          onPostalCodeChange={() => {}}
          onAddressLine1Change={() => {}}
        />
      </NextIntlClientProvider>,
    );
    expect(placeholders()).toEqual([null, null]);
  });

  it("the company form has none", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <CompanyForm
          efkaOptions={null}
          currencyLocked={false}
          initialData={{
            name: "Acme",
            defaultCurrency: "SEK",
            timeZone: "UTC",
            fiscalYearStart: 1,
            taxId: "",
            taxAuthority: "",
            country: "SE",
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
          }}
        />
      </NextIntlClientProvider>,
    );
    expect(placeholders()).toEqual([null, null]);
  });
});
