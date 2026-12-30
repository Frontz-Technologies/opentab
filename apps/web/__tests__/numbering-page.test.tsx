import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The gate the read screens follow: the test fills and empties it.
const state = vi.hoisted(() => ({
  gate: [] as string[],
  seqRows: [] as Record<string, unknown>[],
  series: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/documents", () => ({ DOCUMENT_READ_KINDS: state.gate }));
vi.mock("@/lib/books", () => ({
  readSeries: async () => state.series,
}));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => state.seqRows }) }),
  },
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    user: { name: "n", email: "e" },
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
    state.gate.length = 0;
    state.seqRows.length = 0;
    state.series = null;
  });

  it("with the gate off gives the form the values of invoice_number_sequence", async () => {
    state.seqRows.push({
      prefix: "SEQ-",
      digitCount: 5,
      includeYear: true,
      pattern: "{prefix}{counter:5}",
      nextNumber: 7,
    });
    const html = await render();
    expect(html).toContain('"prefix":"SEQ-"');
    expect(html).toContain('"digitCount":5');
    expect(html).toContain('"includeYear":true');
    expect(html).toContain('"nextNumber":7');
    expect(state.series).toBeNull();
  });

  it("with the gate on gives the form the values of document_series", async () => {
    state.gate.push("invoice");
    state.seqRows.push({ prefix: "OLD-" });
    state.series = {
      prefix: "DOC-",
      digitCount: 3,
      includeYear: false,
      pattern: "{prefix}{counter:3}",
      nextNumber: 9,
    };
    const html = await render();
    expect(html).toContain('"prefix":"DOC-"');
    expect(html).toContain('"digitCount":3');
    expect(html).toContain('"includeYear":false');
    expect(html).toContain('"pattern":"{prefix}{counter:3}"');
    expect(html).toContain('"nextNumber":9');
    expect(html).not.toContain("OLD-");
  });

  it("with the gate on and no series row gives the defaults", async () => {
    state.gate.push("invoice");
    const html = await render();
    expect(html).toContain('"prefix":"INV-"');
    expect(html).toContain('"digitCount":4');
    expect(html).toContain('"includeYear":false');
    expect(html).toContain('"pattern":null');
    expect(html).toContain('"nextNumber":1');
  });
});
