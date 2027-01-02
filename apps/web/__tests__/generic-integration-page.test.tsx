import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The generic settings page 404s for an integration that has its own
// settings page, by slug or by kind, and serves the others.

const { m, withPage, plain } = vi.hoisted(() => ({
  m: { getSession: vi.fn() },
  withPage: {
    kind: "stub",
    label: "Stub With Page",
    settingsPage: { slug: "stub-page", component: "./x" },
    requiresCredentials: false,
  },
  plain: {
    kind: "plain",
    label: "Plain Integration",
    configSchema: { shape: {} },
  },
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock("@/lib/session", () => ({ getSession: m.getSession }));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: object) => unknown) =>
    fn({ select: () => ({ from: () => ({ where: async () => [] }) }) }),
}));
vi.mock("@/lib/country", async () => ({
  ...(await vi.importActual("@/lib/country/schema-introspect")),
  getCountryProvider: () => ({
    code: "GR",
    integrations: [withPage, plain],
  }),
}));
vi.mock("@/components/settings/generic-integration-settings-form", () => ({
  GenericIntegrationSettingsForm: ({ slug }: { slug: string }) =>
    `generic-form:${slug}`,
}));
vi.mock("@/components/layout/page-header", () => ({
  PageHeader: ({ heading }: { heading: string }) => heading,
}));

import IntegrationSettingsPage from "@/app/(app)/settings/integrations/[slug]/page";

const render = (slug: string) =>
  IntegrationSettingsPage({ params: Promise.resolve({ slug }) });

describe("generic integration settings page", () => {
  beforeEach(() => {
    m.getSession.mockResolvedValue({
      org: { id: "o1", countryCode: "GR" },
      user: { name: "A", email: "a@example.com" },
      role: "owner",
    });
  });

  it("sends a role without settings.manage back to the list", async () => {
    m.getSession.mockResolvedValue({
      org: { id: "o1", countryCode: "GR" },
      user: { name: "A", email: "a@example.com" },
      role: "accountant",
    });
    await expect(render("plain")).rejects.toThrow("NEXT_REDIRECT");
  });

  for (const slug of ["stub", "stub-page"]) {
    it(`returns 404 for "${slug}", which has its own page`, async () => {
      await expect(render(slug)).rejects.toThrow("NEXT_NOT_FOUND");
    });
  }

  it("returns 404 for an unknown slug", async () => {
    await expect(render("nope")).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("serves an integration without its own page", async () => {
    const html = renderToStaticMarkup(await render("plain"));
    expect(html).toContain("generic-form:plain");
  });
});
