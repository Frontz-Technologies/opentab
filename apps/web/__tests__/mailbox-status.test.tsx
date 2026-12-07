// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { readActivity } from "../app/(app)/settings/integrations/mailbox/activity";
import { PrivacyNotice } from "../app/(app)/settings/integrations/mailbox/privacy-notice";
import { StatusCard } from "../app/(app)/settings/integrations/mailbox/status-card";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

const wrap = (ui: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {ui}
    </NextIntlClientProvider>,
  );

const account = {
  enabled: true,
  host: "mail.acme-books.test",
  preset: "custom",
};
const limits = { perRun: 20, perDay: 100 };

afterEach(cleanup);

describe("readActivity", () => {
  it("turns anything odd into empty values", () => {
    expect(readActivity(null).recentSkipped).toEqual([]);
    expect(readActivity("x").received).toBe(0);
    const a = readActivity({
      received: -4,
      known: "7",
      recentSkipped: [1, null, { reason: 5, name: {}, date: 3 }],
      givenUp: "no",
      pausedBy: "other",
    });
    expect(a.received).toBe(0);
    expect(a.known).toBe(0);
    expect(a.recentSkipped).toEqual([{ reason: "", name: "", date: null }]);
    expect(a.givenUp).toEqual([]);
    expect(a.pausedBy).toBeNull();
  });
});

describe("StatusCard", () => {
  it("says nothing was read yet for a new account", () => {
    wrap(
      <StatusCard
        account={account}
        sync={null}
        reads={{ waiting: 0, needsAttention: 0 }}
        limits={limits}
        timeZone="UTC"
      />,
    );
    expect(screen.getByText(/Not read yet/)).toBeTruthy();
    expect(screen.getByText(/No files waiting to be read/)).toBeTruthy();
    expect(screen.getByText(/No files need your attention/)).toBeTruthy();
  });

  it("shows the last run, skipped files as plain text, the two file counts and the limit", () => {
    const { container } = wrap(
      <StatusCard
        account={account}
        reads={{ waiting: 2, needsAttention: 3 }}
        limits={limits}
        timeZone="UTC"
        sync={{
          lastSuccessAt: new Date("2031-06-12T10:30:00Z"),
          lastError: null,
          lastCounts: {
            received: 2,
            known: 5,
            skipped: 1,
            pausedBy: "day_limit",
            recentSkipped: [
              {
                reason: "too_large",
                name: "<img src=x onerror=alert(1)>.pdf",
                date: "2031-06-11",
              },
            ],
            givenUp: [
              { reason: "handler_failed", name: "", date: "2031-06-10" },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText(/Last read: Jun 12, 2031/)).toBeTruthy();
    expect(
      screen.getByText(/2 new files, 5 already known, 1 skipped/),
    ).toBeTruthy();
    expect(screen.getByText(/2 files waiting to be read/)).toBeTruthy();
    expect(screen.getByText(/3 files need your attention/)).toBeTruthy();
    expect(
      screen.getByText(/100 files were read in the last 24 hours/),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "<img src=x onerror=alert(1)>.pdf: too large, Jun 11, 2031",
      ),
    ).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Mail of Jun 10, 2031")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Open the to-do list" })
        .getAttribute("href"),
    ).toBe("/documents?tab=todo");
  });

  it("shows the time of the last read in the user's time zone", () => {
    wrap(
      <StatusCard
        account={account}
        reads={{ waiting: 0, needsAttention: 0 }}
        limits={limits}
        timeZone="Pacific/Auckland"
        sync={{
          lastSuccessAt: new Date("2031-06-12T23:30:00Z"),
          lastError: null,
          lastCounts: {},
        }}
      />,
    );
    // 23:30 UTC is already the next day, 11:30, in Auckland.
    expect(screen.getByText(/Last read: Jun 13, 2031/)).toBeTruthy();
  });

  it("shows the paused state and a worded error", () => {
    wrap(
      <StatusCard
        account={{ ...account, enabled: false }}
        reads={{ waiting: 0, needsAttention: 0 }}
        limits={limits}
        timeZone="UTC"
        sync={{
          lastSuccessAt: null,
          lastError: "tls_failed",
          lastCounts: null,
        }}
      />,
    );
    expect(screen.getByText(/Reading is paused/)).toBeTruthy();
    expect(
      screen.getByText(/security certificate could not be verified/),
    ).toBeTruthy();
  });
});

describe("PrivacyNotice", () => {
  const props = {
    folder: "Invoices",
    maxAgeDays: 45,
    maxFileMb: 15,
    maxPerMail: 10,
  };

  it("names the folder, the window and the limits, and the provider when AI is on", () => {
    wrap(
      <PrivacyNotice
        {...props}
        ai={{ on: true, provider: "api.example.test" }}
      />,
    );
    expect(
      screen.getByText(
        /\(Invoices\)\. On the first read, only mail from the last 45 days/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/up to 15 MB are taken, at most 10 per mail/),
    ).toBeTruthy();
    expect(screen.getByText(/It goes to api\.example\.test/)).toBeTruthy();
    expect(screen.getByText(/opened read-only/)).toBeTruthy();
  });

  it("says nothing is sent when AI is off, and works before an account exists", () => {
    wrap(
      <PrivacyNotice
        {...props}
        folder={null}
        ai={{ on: false, provider: null }}
      />,
    );
    expect(screen.getByText(/nothing is sent/)).toBeTruthy();
    expect(screen.queryByText(/It goes to/)).toBeNull();
    expect(screen.getByText(/not chosen yet/)).toBeTruthy();
  });
});
