// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { RegisterClient } from "../app/(auth)/register/register-client";

const signUpEmail = vi.fn();

vi.mock("@/lib/auth-client", () => ({
  signUp: { email: (...args: unknown[]) => signUpEmail(...args) },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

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

const wrap = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    {ui}
  </NextIntlClientProvider>
);

const COUNTRY_LABEL = "Country of your business";
const CURRENCY_LABEL = "Currency of your books";

const countryTrigger = () =>
  screen.getByRole("button", { name: COUNTRY_LABEL });
const currencyTrigger = () =>
  screen.getByRole("button", { name: CURRENCY_LABEL });

async function pickCountry(name: string) {
  fireEvent.click(countryTrigger());
  const option = await screen.findByRole("option", { name });
  fireEvent.click(option);
}

async function pickCurrency(label: RegExp) {
  fireEvent.click(currencyTrigger());
  const option = await screen.findByText(label);
  fireEvent.click(option);
}

function fillRequiredFields() {
  fireEvent.change(screen.getByRole("textbox", { name: "Full name" }), {
    target: { value: "Jane Smith" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Email" }), {
    target: { value: "jane@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "longenough1" },
  });
  fireEvent.change(screen.getByLabelText("Confirm password"), {
    target: { value: "longenough1" },
  });
}

const submitButton = () =>
  screen.getByRole("button", { name: /Create account|Creating account/ });

beforeEach(() => {
  signUpEmail.mockReset();
  signUpEmail.mockResolvedValue({ data: null, error: null });
});

describe("RegisterClient company fields", () => {
  it("Denmark pre-selects DKK", async () => {
    render(wrap(<RegisterClient termsUrl={null} privacyUrl={null} />));
    await pickCountry("Denmark");
    expect(currencyTrigger().textContent).toMatch(/DKK/);
  });

  it("a chosen currency survives a change of country", async () => {
    render(wrap(<RegisterClient termsUrl={null} privacyUrl={null} />));
    await pickCountry("Denmark");
    await pickCurrency(/USD/);
    expect(currencyTrigger().textContent).toMatch(/USD/);
    await pickCountry("Greece");
    expect(currencyTrigger().textContent).toMatch(/USD/);
  });

  it("both are sent", async () => {
    render(wrap(<RegisterClient termsUrl={null} privacyUrl={null} />));
    fillRequiredFields();
    await pickCountry("Denmark");
    fireEvent.click(submitButton());
    await vi.waitFor(() => expect(signUpEmail).toHaveBeenCalledTimes(1));
    expect(signUpEmail).toHaveBeenCalledWith(
      expect.objectContaining({ country: "DK", currency: "DKK" }),
    );
  });

  it("the button waits for both", async () => {
    render(wrap(<RegisterClient termsUrl={null} privacyUrl={null} />));
    fillRequiredFields();
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    // United States has no suggested currency, so the currency stays unset.
    await pickCountry("United States");
    expect(submitButton().hasAttribute("disabled")).toBe(true);
    await pickCurrency(/EUR/);
    expect(submitButton().hasAttribute("disabled")).toBe(false);
  });
});
