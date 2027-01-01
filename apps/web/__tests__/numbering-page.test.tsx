import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({
  series: null as Record<string, unknown> | null,
  first: { ok: true, data: { number: "INV-0001", counter: 1 } } as {
    ok: boolean;
    data?: { number: string; counter: number };
  },
  executeArgs: [] as unknown[][],
}));

vi.mock("@/lib/books", () => ({
  readSeries: async () => state.series,
}));
vi.mock("@/lib/capabilities", () => ({
  execute: async (...args: unknown[]) => {
    state.executeArgs.push(args);
    return state.first;
  },
}));
vi.mock("@/lib/web-context", () => ({ contextForWeb: async () => ({}) }));
vi.mock("@/lib/tenancy", () => ({
  inOrg: (_scope: unknown, fn: (db: object) => unknown) => fn({}),
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    user: { id: "u1", name: "n", email: "e" },
    role: "owner",
    org: { id: "org-1" },
  })),
}));
vi.mock("@/lib/permissions", () => ({ can: () => true }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("@/components/layout/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/app/(app)/settings/numbering/numbering-form", () => ({
  NumberingForm: (p: { initial: unknown }) => (
    <pre data-testid="form">{JSON.stringify(p.initial)}</pre>
  ),
}));

import NumberingPage from "@/app/(app)/settings/numbering/page";

const render = async () =>
  renderToStaticMarkup(await NumberingPage()).replace(/&quot;/g, '"');

describe("settings/numbering page", () => {
  beforeEach(() => {
    state.series = null;
    state.first = { ok: true, data: { number: "INV-0001", counter: 1 } };
    state.executeArgs.length = 0;
  });

  it("gives the form the values of document_series and the first answer", async () => {
    state.series = {
      prefix: "DOC-",
      digitCount: 3,
      includeYear: false,
      pattern: "{prefix}{counter:3}",
      nextNumber: 9,
    };
    state.first = { ok: true, data: { number: "DOC-009", counter: 9 } };
    const html = await render();
    expect(html).toContain('"prefix":"DOC-"');
    expect(html).toContain('"digitCount":3');
    expect(html).toContain('"includeYear":false');
    expect(html).toContain('"pattern":"{prefix}{counter:3}"');
    expect(html).toContain('"number":"DOC-009"');
    expect(html).toContain('"counter":9');
    expect(state.executeArgs[0]?.[0]).toBe("preview_invoice_numbering");
  });

  it("passes the counter the next issue gets, past imported numbers", async () => {
    state.series = {
      prefix: "INV-",
      digitCount: 4,
      includeYear: false,
      pattern: null,
      nextNumber: 1,
    };
    state.first = { ok: true, data: { number: "INV-0058", counter: 58 } };
    const html = await render();
    expect(html).toContain('"number":"INV-0058"');
    expect(html).toContain('"counter":58');
    expect(html).not.toContain("storedCounter");
    expect(html).not.toContain('"year"');
  });

  it("with no series row gives the defaults", async () => {
    const html = await render();
    expect(html).toContain('"prefix":"INV-"');
    expect(html).toContain('"digitCount":4');
    expect(html).toContain('"includeYear":false');
    expect(html).toContain('"pattern":null');
    expect(html).toContain('"counter":1');
  });
});
