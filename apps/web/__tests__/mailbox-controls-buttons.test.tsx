// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/(app)/settings/integrations/mailbox/control-actions", () => ({
  readMailboxNow: vi.fn(),
  rereadMailboxFolder: vi.fn(),
  setMailboxEnabled: vi.fn(),
}));

import { MailboxControls } from "../app/(app)/settings/integrations/mailbox/mailbox-controls";

const show = (enabled: boolean) =>
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <MailboxControls enabled={enabled} />
    </NextIntlClientProvider>,
  );
const button = (name: string) =>
  screen.getByRole("button", { name }) as HTMLButtonElement;

afterEach(cleanup);

describe("MailboxControls", () => {
  it("offers Read now and Re-read the folder while reading is on", () => {
    show(true);
    expect(button("Read now").disabled).toBe(false);
    expect(button("Re-read the folder").disabled).toBe(false);
    expect(button("Pause").disabled).toBe(false);
  });

  it("disables both reads while paused, since nothing runs until Resume", () => {
    show(false);
    expect(button("Read now").disabled).toBe(true);
    expect(button("Re-read the folder").disabled).toBe(true);
    expect(button("Resume").disabled).toBe(false);
  });
});
