import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const m = vi.hoisted(() => ({
  status: vi.fn(),
  sync: vi.fn(),
  form: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    user: { name: "n", email: "e" },
    role: "owner",
    org: { id: "org-1", countryCode: "GR", defaultCurrency: "EUR" },
  })),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/app/(app)/settings/integrations/mydata/actions", () => ({
  getMyDataCredentialsStatus: m.status,
}));
vi.mock("@/app/(app)/settings/integrations/mydata/sync-actions", () => ({
  getRecentBulkBatches: vi.fn(async () => ({
    ok: true,
    data: { batches: [] },
  })),
}));
vi.mock("@/lib/country/providers/gr/integrations/mydata", async (orig) => ({
  ...(await orig<object>()),
  getSyncStatus: m.sync,
}));
vi.mock("@/lib/capabilities", async (orig) => ({
  ...(await orig<object>()),
  contextForWeb: vi.fn(async () => ({})),
  todayFor: () => "2026-07-15",
}));
vi.mock("@/app/(app)/settings/integrations/mydata/sync-status-card", () => ({
  SyncStatusCard: () => null,
}));
vi.mock("@/app/(app)/settings/integrations/mydata/mark-paid-panel", () => ({
  MarkPaidPanel: () => null,
}));
vi.mock("@/app/(app)/settings/integrations/mydata/bulk-history", () => ({
  BulkHistory: () => null,
}));
vi.mock(
  "@/app/(app)/settings/integrations/mydata/mydata-settings-form",
  () => ({
    MyDataSettingsForm: (p: { credentials: unknown }) => {
      m.form(p.credentials);
      return <pre data-testid="form" />;
    },
  }),
);

import Page from "@/app/(app)/settings/integrations/mydata/page";

beforeEach(() => {
  m.status.mockReset();
  m.sync.mockReset().mockResolvedValue({ startDate: null });
  m.form.mockReset();
});

describe("the myDATA settings page", () => {
  it("throws, and shows no form, when the stored login cannot be read", async () => {
    m.status.mockResolvedValue({
      ok: false,
      error: { code: "internal", message: "x" },
    });
    await expect(Page()).rejects.toThrow();
    expect(m.form).not.toHaveBeenCalled();
  });

  it("shows the form with no login when none is stored", async () => {
    m.status.mockResolvedValue({ ok: true, data: null });
    renderToStaticMarkup(await Page());
    expect(m.form).toHaveBeenCalledWith(null);
  });

  it("says that a saved login cannot be read, in place of the sync status", async () => {
    m.status.mockResolvedValue({
      ok: true,
      data: { enabled: true, readable: false, environment: "sandbox" },
    });
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("unreadableLogin");
  });
});
