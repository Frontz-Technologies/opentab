import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const prefs = vi.hoisted(() => vi.fn());

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ user: { name: "n", email: "e" } })),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/lib/actions/user-preferences", () => ({
  getUserPreferences: prefs,
}));
vi.mock("@/app/(app)/settings/general/general-form", () => ({
  GeneralForm: (p: { initialData: unknown }) => (
    <pre data-testid="form">{JSON.stringify(p.initialData)}</pre>
  ),
}));
vi.mock("@/app/(app)/settings/appearance/appearance-form", () => ({
  AppearanceForm: (p: { initialData: unknown }) => (
    <pre data-testid="form">{JSON.stringify(p.initialData)}</pre>
  ),
}));

import GeneralPage from "@/app/(app)/settings/general/page";
import AppearancePage from "@/app/(app)/settings/appearance/page";

const cases = [
  {
    name: "settings/general",
    Page: GeneralPage,
    defaults: [
      '"locale":"en"',
      '"dateFormat":"DD/MM/YYYY"',
      '"numberFormat":"eu"',
    ],
    stored: { locale: "el" },
    storedExpect: ['"locale":"el"'],
  },
  {
    name: "settings/appearance",
    Page: AppearancePage,
    defaults: ['"theme":"dark"', '"density":"comfortable"'],
    stored: { theme: "light" },
    storedExpect: ['"theme":"light"'],
  },
];

const render = async (Page: () => Promise<React.ReactElement>) =>
  renderToStaticMarkup(await Page()).replace(/&quot;/g, '"');

describe("settings pages", () => {
  beforeEach(() => prefs.mockReset());

  it.each(cases)(
    "$name throws and renders no form when the read fails",
    async ({ Page }) => {
      prefs.mockResolvedValue({
        ok: false,
        error: { code: "internal", message: "x" },
      });
      await expect(Page()).rejects.toThrow();
    },
  );

  it.each(cases)(
    "$name gives the form defaults when there is no row",
    async ({ Page, defaults }) => {
      prefs.mockResolvedValue({ ok: true, data: null });
      const html = await render(Page);
      for (const part of defaults) expect(html).toContain(part);
    },
  );

  it.each(cases)(
    "$name gives the form the stored values",
    async ({ Page, stored, storedExpect }) => {
      prefs.mockResolvedValue({ ok: true, data: stored });
      const html = await render(Page);
      for (const part of storedExpect) expect(html).toContain(part);
    },
  );
});
