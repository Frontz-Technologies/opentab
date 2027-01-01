// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("../app/(app)/settings/organisation/actions", () => ({
  updateCompanySettings: vi.fn(),
}));

import { CompanyForm } from "../app/(app)/settings/organisation/company-form";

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

function renderForm(currencyLocked: boolean) {
  return render(
    <NextIntlClientProvider locale="en" messages={en}>
      <CompanyForm
        efkaOptions={null}
        currencyLocked={currencyLocked}
        initialData={initialData}
      />
    </NextIntlClientProvider>,
  );
}

describe("CompanyForm currency lock", () => {
  afterEach(cleanup);

  it("disables the currency button and points to the explanation when locked", () => {
    renderForm(true);
    const button = screen.getByRole("button", {
      name: /EUR/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const describedBy = button.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const describedElement = document.getElementById(describedBy!);
    expect(describedElement).toBeTruthy();
    expect(describedElement!.textContent).toBe(
      en.common.capabilityErrors.currencyLocked,
    );
    expect(
      document.querySelector<HTMLInputElement>('input[name="defaultCurrency"]')!
        .value,
    ).toBe("EUR");
  });

  it("leaves the currency button interactive when not locked", () => {
    renderForm(false);
    const button = screen.getByRole("button", {
      name: /EUR/,
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-describedby")).toBeNull();
    expect(
      screen.queryByText(en.common.capabilityErrors.currencyLocked),
    ).toBeNull();
  });
});
