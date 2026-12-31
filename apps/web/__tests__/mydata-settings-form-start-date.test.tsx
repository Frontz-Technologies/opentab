// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

// Reconnect after credential deletion must prefill the saved start date, not 1
// January: saving writes it and would re-read excluded history.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("@/app/(app)/settings/integrations/mydata/actions", () => ({
  saveMyDataCredentials: vi.fn(),
  testMyDataConnection: vi.fn(),
  deleteMyDataCredentials: vi.fn(),
}));

const { MyDataSettingsForm } =
  await import("../app/(app)/settings/integrations/mydata/mydata-settings-form");

function renderForm(savedStartDate?: string, today = "2026-07-15") {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MyDataSettingsForm
        credentials={null}
        savedStartDate={savedStartDate}
        today={today}
      />
    </NextIntlClientProvider>,
  );
  return screen.getByLabelText(/start/i) as HTMLInputElement;
}

describe("MyDataSettingsForm start date", () => {
  it("offers the saved start date when one exists", () => {
    expect(renderForm("2024-07-01").value).toBe("2024-07-01");
  });

  it("offers 1 January of the company's year when none was saved", () => {
    expect(renderForm(undefined, "2031-01-01").value).toBe("2031-01-01");
  });

  it("allows dates up to the company's day", () => {
    expect(renderForm(undefined, "2031-03-05").max).toBe("2031-03-05");
  });
});

describe("MyDataSettingsForm with a stored login that does not work", () => {
  it.each(["unreadable", "undecryptable"] as const)(
    "does not say Connected: %s",
    (login) => {
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <MyDataSettingsForm
            credentials={{
              id: "1",
              aadeUserId: "user1",
              environment: "sandbox",
              isActive: true,
              lastValidatedAt: null,
              login,
            }}
            today="2026-07-15"
          />
        </NextIntlClientProvider>,
      );
      const t = en.integrations.mydata;
      expect(screen.queryByText(t.connected)).toBeNull();
      expect(screen.getByText(t.connectionFailing)).toBeTruthy();
    },
  );
});
