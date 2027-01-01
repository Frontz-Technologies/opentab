import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ today: "2024-06-15" }));

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    org: { countryCode: "GR" },
    user: { name: "n", email: "e" },
  })),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(
    async () => (key: string, values?: unknown) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
  ),
}));

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/app/(app)/reports/reports-tabs", () => ({
  ReportsTabs: () => null,
}));

vi.mock("@/lib/capabilities", () => ({
  todayFor: (ctx: { now: () => Date }) => ctx.now().toISOString().slice(0, 10),
}));
vi.mock("@/lib/web-context", () => ({
  contextForWeb: vi.fn(async () => ({
    now: () => new Date(`${h.today}T12:00:00Z`),
    org: { timeZone: "Europe/Athens" },
  })),
}));

import TaxProjectionPage from "@/app/(app)/reports/tax-projection/page";

describe("tax projection page", () => {
  it("says there is no tax table for a year without one", async () => {
    const html = renderToStaticMarkup(await TaxProjectionPage());
    expect(html).toContain("tableMissing:{&quot;year&quot;:2024}");
  });

  it("keeps the usual text for a year with tables", async () => {
    h.today = "2026-06-15";
    const html = renderToStaticMarkup(await TaxProjectionPage());
    expect(html).toContain("comingSoonSubtext");
    expect(html).not.toContain("tableMissing");
  });
});
