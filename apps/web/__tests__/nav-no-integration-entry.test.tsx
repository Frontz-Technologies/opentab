// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "@/messages/en.json";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/layout/app-sidebar";
import { MobileNav } from "@/components/layout/mobile-nav";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

beforeAll(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
});

afterEach(cleanup);

function integrationLinks(container: HTMLElement) {
  return Array.from(container.querySelectorAll("a")).filter((a) =>
    (a.getAttribute("href") ?? "").startsWith("/integrations/"),
  );
}

describe("nav has no placeholder integration entry", () => {
  it("AppSidebar", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <SidebarProvider>
          <AppSidebar orgName="Acme" />
        </SidebarProvider>
      </NextIntlClientProvider>,
    );
    expect(integrationLinks(container)).toHaveLength(0);
    expect(screen.queryByText("Integrations")).toBeNull();
  });

  it("MobileNav", () => {
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <MobileNav />
      </NextIntlClientProvider>,
    );
    expect(integrationLinks(container)).toHaveLength(0);
  });
});
