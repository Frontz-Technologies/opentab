// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { AiPrivacyNotice } from "../components/settings/ai-privacy-notice";

const wrap = (ui: React.ReactNode, locale = "en", messages: object = en) =>
  render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
      {ui}
    </NextIntlClientProvider>,
  );

afterEach(cleanup);

describe("AiPrivacyNotice", () => {
  it("has an entry for chat, receipts, mail documents and CSV import", () => {
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />);
    for (const name of ["Chat", "Receipts", "Mail documents", "CSV import"]) {
      expect(screen.getByRole("heading", { name })).toBeTruthy();
    }
  });

  it("says what chat, receipts, mail and CSV send", () => {
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />);
    expect(
      screen.getByText(/whole saved conversation.*fiscal-year start month/),
    ).toBeTruthy();
    expect(screen.getByText(/names of your expense categories/)).toBeTruthy();
    expect(screen.getByText(/Only the attachment file/)).toBeTruthy();
    expect(
      screen.getByText(
        /up to 3 sample values per column.*32 characters.*up to 25 columns.*by itself/,
      ),
    ).toBeTruthy();
  });

  it("says nothing is sent while off when no deployment key is set", () => {
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />);
    expect(screen.getByText(/None of your data is sent while/)).toBeTruthy();
    expect(screen.queryByText(/sets its own AI key/)).toBeNull();
  });

  it("says some features can run while off when the deployment sets a key", () => {
    wrap(<AiPrivacyNotice keyFromEnv showEuHint={false} />);
    expect(
      screen.getByText(/chat and receipt reading still use it/),
    ).toBeTruthy();
    expect(screen.queryByText(/None of your data is sent while/)).toBeNull();
  });

  it("shows the EU hint only when asked", () => {
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />);
    expect(screen.getByText(/Requesty EU/)).toBeTruthy();
    cleanup();
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint={false} />);
    expect(screen.queryByText(/Requesty EU/)).toBeNull();
  });

  it("renders in Greek and Spanish", () => {
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />, "el", el);
    expect(screen.getByRole("heading", { name: "Συνομιλία" })).toBeTruthy();
    cleanup();
    wrap(<AiPrivacyNotice keyFromEnv={false} showEuHint />, "es", es);
    expect(
      screen.getByRole("heading", { name: "Importación CSV" }),
    ).toBeTruthy();
  });
});
