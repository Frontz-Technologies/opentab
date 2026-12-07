// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { syncNoticeState, type SyncRow } from "../lib/sync-notice";
import { SyncStatusNotice } from "../components/sync-status-notice";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const NOW = new Date("2031-06-12T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const row = (over: Partial<SyncRow> = {}): SyncRow => ({
  enabled: true,
  lastError: null,
  lastSuccessAt: hoursAgo(1),
  since: hoursAgo(500),
  ...over,
});

afterEach(cleanup);

describe("syncNoticeState", () => {
  it("is quiet when all is well", () => {
    expect(syncNoticeState(row(), NOW)).toBeNull();
  });

  it("raises an error for an enabled connector with a last error", () => {
    expect(syncNoticeState(row({ lastError: "auth_failed" }), NOW)).toBe(
      "error",
    );
  });

  it("goes stale at 24 hours without a success, not before", () => {
    expect(syncNoticeState(row({ lastSuccessAt: hoursAgo(23.9) }), NOW)).toBe(
      null,
    );
    expect(syncNoticeState(row({ lastSuccessAt: hoursAgo(24) }), NOW)).toBe(
      "stale",
    );
  });

  it("gives a new connector a day of grace, counted from `since`", () => {
    const fresh = row({ lastSuccessAt: null, since: hoursAgo(5) });
    expect(syncNoticeState(fresh, NOW)).toBeNull();
    expect(syncNoticeState({ ...fresh, since: hoursAgo(25) }, NOW)).toBe(
      "stale",
    );
  });

  it("gives a just-saved connector a day of grace even after an old success", () => {
    const saved = row({ lastSuccessAt: hoursAgo(72), since: hoursAgo(0.08) });
    expect(syncNoticeState(saved, NOW)).toBeNull();
    expect(syncNoticeState({ ...saved, since: hoursAgo(25) }, NOW)).toBe(
      "stale",
    );
  });

  it("never raises a notice for a paused connector", () => {
    expect(
      syncNoticeState(
        row({ enabled: false, lastError: "auth_failed", lastSuccessAt: null }),
        NOW,
      ),
    ).toBeNull();
  });
});

describe("SyncStatusNotice", () => {
  const show = (r: SyncRow, errorText?: string) =>
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SyncStatusNotice
          label="Invoice mailbox"
          href="/settings/integrations/mailbox"
          row={r}
          errorText={errorText}
          now={NOW}
        />
      </NextIntlClientProvider>,
    );

  it("renders nothing for a healthy row", () => {
    expect(show(row()).container.textContent).toBe("");
  });

  it("shows the error in words with a link to the settings", () => {
    show(row({ lastError: "auth_failed" }), "The server said no.");
    expect(
      screen.getByText(
        "Invoice mailbox: the last read failed. The server said no.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open settings" }).getAttribute("href"),
    ).toBe("/settings/integrations/mailbox");
  });

  it("shows the stopped-reading text for a stale row, for any connector's row", () => {
    show(row({ lastSuccessAt: hoursAgo(30) }));
    expect(
      screen.getByText(/has read nothing for more than a day/),
    ).toBeTruthy();
  });
});
