// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import { AppSidebar } from "../components/layout/app-sidebar";
import { MobileMoreSheet } from "../components/layout/mobile-more-sheet";
import { SidebarProvider } from "../components/ui/sidebar";
import { TooltipProvider } from "../components/ui/tooltip";

const m = vi.hoisted(() => ({ runAction: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("@/lib/capabilities", () => ({ runAction: m.runAction }));

import { openApprovals } from "../app/(app)/approvals/count";

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia ??= ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const withIntl = (ui: React.ReactNode) => (
  <NextIntlClientProvider locale="en" messages={en}>
    <TooltipProvider>
      <SidebarProvider>{ui}</SidebarProvider>
    </TooltipProvider>
  </NextIntlClientProvider>
);

describe("the menu entry", () => {
  it("shows the count in the sidebar and goes to the page", () => {
    render(withIntl(<AppSidebar orgName="Org" approvals={3} />));
    const link = screen.getByRole("link", { name: /Approvals \(3\)/ });
    expect(link.getAttribute("href")).toBe("/approvals");
  });

  it("is not in the sidebar at zero", () => {
    render(withIntl(<AppSidebar orgName="Org" approvals={0} />));
    expect(screen.queryByText(/Approvals/)).toBeNull();
    cleanup();
    render(withIntl(<AppSidebar orgName="Org" />));
    expect(screen.queryByText(/Approvals/)).toBeNull();
  });

  it("shows the count in the mobile sheet, and not at zero", () => {
    render(withIntl(<MobileMoreSheet approvals={2} />));
    fireEvent.click(screen.getByText("More"));
    expect(screen.getByRole("link", { name: /Approvals \(2\)/ })).toBeTruthy();
    cleanup();
    render(withIntl(<MobileMoreSheet approvals={0} />));
    fireEvent.click(screen.getByText("More"));
    expect(screen.queryByText(/Approvals/)).toBeNull();
  });
});

describe("the count", () => {
  it("costs no query while connected apps are off", async () => {
    vi.stubEnv("FEATURE_MCP", "");
    expect(await openApprovals()).toBe(0);
    expect(m.runAction).not.toHaveBeenCalled();
  });

  it("is the total of the database when on, and zero when the read is refused", async () => {
    vi.stubEnv("FEATURE_MCP", "on");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://opentab.example.test");
    m.runAction.mockResolvedValueOnce({
      ok: true,
      data: { items: [], total: 4 },
    });
    expect(await openApprovals()).toBe(4);
    expect(m.runAction).toHaveBeenCalledWith("list_proposals", { limit: 1 });
    m.runAction.mockResolvedValueOnce({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await openApprovals()).toBe(0);
  });
});
