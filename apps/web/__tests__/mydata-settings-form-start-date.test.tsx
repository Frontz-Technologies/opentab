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

function renderForm(savedStartDate?: string) {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MyDataSettingsForm credentials={null} savedStartDate={savedStartDate} />
    </NextIntlClientProvider>,
  );
  return screen.getByLabelText(/start/i) as HTMLInputElement;
}

describe("MyDataSettingsForm start date", () => {
  it("offers the saved start date when one exists", () => {
    expect(renderForm("2024-07-01").value).toBe("2024-07-01");
  });

  it("offers 1 January of this year when none was saved", () => {
    const year = new Date().toISOString().slice(0, 4);
    expect(renderForm().value).toBe(`${year}-01-01`);
  });
});
