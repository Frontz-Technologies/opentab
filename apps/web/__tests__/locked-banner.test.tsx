// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));

import { LockedBanner } from "@/app/(app)/expenses/[id]/edit/expense-edit-sections";

describe("LockedBanner", () => {
  afterEach(cleanup);

  it("links to the Inbox when an amount flag is open", () => {
    render(<LockedBanner hasFlag />);
    expect(
      screen.getByText("lockedBannerLink").closest("a")?.getAttribute("href"),
    ).toBe("/inbox");
  });

  it("shows no link without an open flag", () => {
    render(<LockedBanner hasFlag={false} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("lockedBannerDelete")).toBeTruthy();
  });
});
