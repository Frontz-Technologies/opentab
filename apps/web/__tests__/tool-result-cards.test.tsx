// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { ToolResultCard } from "../components/ai/tool-results";
import {
  labelOrFallback,
  monthLabel,
  safeHref,
} from "../components/ai/tool-results/labels";

// jsdom has no ResizeObserver, which Recharts' ResponsiveContainer needs.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const ID = "11111111-1111-4111-8111-111111111111";
const FALLBACK = <p data-testid="fallback">plain</p>;

function meta(over: Record<string, unknown> = {}) {
  return {
    currency: "EUR",
    timeZone: "Europe/Athens",
    basis: { dateField: "issue_date", amounts: "gross_incl_vat" },
    sources: [],
    sourceCount: 3,
    lastSynced: "2026-07-14T08:30:00.000Z",
    ...over,
  };
}

const revenue = {
  period: { start: "2026-01-01", end: "2026-03-31" },
  total: 1234.5,
  invoiceCount: 3,
  comparison: {
    start: "2025-01-01",
    end: "2025-03-31",
    total: 1000,
    deltaPercent: 23.5,
  },
  series: [
    { month: "2026-01", total: 400 },
    { month: "2026-02", total: 500 },
    { month: "2026-03", total: 334.5 },
  ],
  meta: meta({
    sources: [
      {
        type: "invoices",
        id: "issued:2026-01-01..2026-03-31",
        label: "3 invoices",
      },
    ],
  }),
};

function show(
  toolName: string,
  output: unknown,
  { messages = en, locale = "en" } = {},
) {
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <ToolResultCard toolName={toolName} output={output} fallback={FALLBACK} />
    </NextIntlClientProvider>,
  );
}

const has = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-testid="${id}"]`) !== null;

describe("tool result cards", () => {
  it("revenue card shows the figures, a chart, the source count and last sync", () => {
    const { container } = show("get_revenue_summary", revenue);
    const text = container.textContent ?? "";
    expect(has(container, "tool-card")).toBe(true);
    expect(has(container, "tool-bar-chart")).toBe(true);
    expect(text).toContain("1.234,50");
    expect(text).toContain("3 invoices");
    expect(text).toContain("Source: 3 records");
    expect(text).toContain("Last synced");
    expect(text).toContain("23,5% change");
    expect(text).toContain("Jan 1, 2025 to Mar 31, 2025");
    expect(container.querySelector("a")).toBeNull();
  });

  it("the card follows the chat panel width and never breaks inside a word", () => {
    const { container } = show("get_revenue_summary", revenue);
    const card = container.querySelector('[data-testid="tool-card"]');
    expect(card?.className).toContain("@container");
    expect(card?.className).toContain("[overflow-wrap:normal]");
  });

  it("links single sources by id, with fallback labels and hostile labels as text", () => {
    const ID2 = "22222222-2222-4222-8222-222222222222";
    const { container } = show("get_revenue_summary", {
      ...revenue,
      meta: {
        ...revenue.meta,
        sources: [
          { type: "invoice", id: ID, label: "" },
          { type: "contact", id: ID2, label: "[x](https://x.test)" },
          { type: "contact", id: "not-a-uuid", label: "No link" },
        ],
      },
    });
    const links = [...container.querySelectorAll("a")];
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      `/invoices/${ID}`,
      `/contacts/${ID2}`,
    ]);
    expect(links[0].textContent).toBe("No number");
    expect(links[1].textContent).toBe("[x](https://x.test)");
    expect(container.innerHTML).not.toMatch(/href="[^"]*x\.test/);
    expect(container.textContent).not.toContain("No link");
  });

  it("says there is nothing to compare when the earlier period was empty", () => {
    const { container } = show("get_revenue_summary", {
      ...revenue,
      comparison: { ...revenue.comparison, deltaPercent: null },
    });
    expect(container.textContent).toContain("Nothing to compare with.");
  });

  it("labels months with the year and notes the cap on a 30-month range", () => {
    const series = Array.from({ length: 30 }, (_, i) => {
      const m = i % 12;
      return {
        month: `${2024 + Math.floor(i / 12)}-${String(m + 1).padStart(2, "0")}`,
        total: 100,
      };
    });
    const { container } = show("get_revenue_summary", {
      ...revenue,
      series,
    });
    expect(container.textContent).toContain(
      "The chart shows the last 24 months.",
    );
    const items = [
      ...container.querySelectorAll('[data-testid="tool-bar-chart"] ul li'),
    ];
    expect(items).toHaveLength(24);
    expect(items[0].textContent).toContain("Jul 24");
    expect(items[23].textContent).toContain("Jun 26");
    expect(monthLabel("2025-03", "en", true)).toBe("Mar 25");
    expect(monthLabel("2025-03", "en")).toBe("Mar");
  });

  it("shows no last-months note for a short series", () => {
    const { container } = show("get_revenue_summary", revenue);
    expect(container.textContent).not.toContain("The chart shows the last");
  });

  it("says no source has synced when lastSynced is null", () => {
    const { container } = show("get_revenue_summary", {
      ...revenue,
      meta: { ...revenue.meta, lastSynced: null },
    });
    expect(container.textContent).toContain("No connected source has synced");
  });

  it.each([
    ["Greek", el, "el", "Έσοδα"],
    ["Spanish", es, "es", "Ingresos"],
  ])("renders in %s", (_n, messages, locale, title) => {
    const { container } = show("get_revenue_summary", revenue, {
      messages: messages as typeof en,
      locale,
    });
    expect(container.textContent).toContain(title);
  });

  describe("falls back to the plain card, never a crash", () => {
    const cases: Array<[string, string, unknown]> = [
      ["a tool without a card", "get_something_new", revenue],
      ["a removed tool", "getRevenueSummary", { total: 5 }],
      ["a prototype name", "constructor", revenue],
      [
        "a renamed field",
        "get_revenue_summary",
        { ...revenue, total: undefined },
      ],
      [
        "a field of the wrong type",
        "get_revenue_summary",
        { ...revenue, series: "x" },
      ],
      ["no output", "get_revenue_summary", null],
      ["a string output", "get_revenue_summary", "boom"],
    ];
    it.each(cases)("for %s", (_n, tool, output) => {
      const { container } = show(tool, output);
      expect(has(container, "fallback")).toBe(true);
      expect(has(container, "tool-card")).toBe(false);
    });

    it("when the card itself throws while rendering", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { container } = show("get_revenue_summary", {
        ...revenue,
        meta: { ...revenue.meta, currency: "€€€" },
      });
      spy.mockRestore();
      expect(has(container, "fallback")).toBe(true);
    });
  });
});

describe("labels", () => {
  it.each([
    ["", "Unnamed"],
    ["  ", "Unnamed"],
    ["​‏", "Unnamed"],
    [null, "Unnamed"],
    [" Acme ", "Acme"],
  ])("labelOrFallback(%j)", (name, expected) => {
    expect(labelOrFallback(name, "Unnamed")).toBe(expected);
  });

  it.each([
    [{ type: "invoice", id: ID }, `/invoices/${ID}`],
    [{ type: "contact", id: ID }, `/contacts/${ID}`],
    [{ type: "expense", id: ID }, `/expenses/${ID}`],
    [{ type: "invoices", id: "issued:2026-01-01..2026-03-31" }, null],
    [{ type: "invoice", id: `${ID}/../x` }, null],
    [{ type: "invoice", id: "javascript:alert(1)" }, null],
    [{ type: "__proto__", id: ID }, null],
  ])("safeHref(%j)", (source, expected) => {
    expect(safeHref(source)).toBe(expected);
  });
});
