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
    asOfDate: "2026-07-15",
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

const clients = (names: string[]) => ({
  period: revenue.period,
  total: 1000,
  clients: names.map((name, i) => ({
    contactId: i === 0 ? ID : `not-a-uuid-${i}`,
    name,
    total: 100,
    share: 10,
  })),
  otherTotal: 0,
  top1Share: 10,
  top3Share: 30,
  meta: meta({
    sources: names.map((label, i) => ({
      type: "contact",
      id: i === 0 ? ID : `not-a-uuid-${i}`,
      label,
    })),
  }),
});

const unpaid = {
  totals: { outstanding: 500, overdue: 200, count: 2, overdueCount: 1 },
  ageing: [
    { bucket: "not_due", total: 300, count: 1 },
    { bucket: "overdue_1_30", total: 200, count: 1 },
    { bucket: "overdue_over_90", total: 0, count: 0 },
  ],
  invoices: [
    {
      id: ID,
      number: null,
      client: "",
      dueDate: "2026-07-10",
      daysOverdue: 5,
      balance: 200,
    },
  ],
  page: { total: 2 },
  meta: meta({ sources: [{ type: "invoice", id: ID, label: "" }] }),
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

  it("clients card prints the tool's total, shares and one bar row per client", () => {
    const { container } = show("list_top_clients", clients(["A", "B"]));
    const text = container.textContent ?? "";
    expect(text).toContain("1.000,00");
    expect(text).toContain("10,0%");
    expect(text).toContain("30,0%");
    expect(
      container.querySelectorAll("[data-testid='tool-bar-rows'] li"),
    ).toHaveLength(2);
  });

  it("clients card shows the rest as one row and hides it when it is zero", () => {
    const base = clients(["A"]);
    const withOther = show("list_top_clients", { ...base, otherTotal: 250 });
    expect(withOther.container.textContent).toContain("Other clients");
    expect(withOther.container.textContent).toContain("250,00");
    const without = show("list_top_clients", base);
    expect(without.container.textContent).not.toContain("Other clients");
  });

  it("shows shares in the user's number format", () => {
    const { container } = show("list_top_clients", {
      ...clients(["A"]),
      top1Share: 12.5,
    });
    expect(container.textContent).toContain("12,5%");
  });

  it("leaves out the share line when the shares are null", () => {
    const { container } = show("list_top_clients", {
      ...clients(["A"]),
      top1Share: null,
      top3Share: null,
    });
    expect(container.textContent).not.toContain("Largest client");
  });

  it("gives a client name that cleaned to nothing a fallback label", () => {
    const { container } = show("list_top_clients", clients(["", "​  "]));
    const rows = container.querySelectorAll("[data-testid='tool-bar-rows'] li");
    expect([...rows].map((r) => r.textContent)).toEqual([
      expect.stringContaining("Unnamed client"),
      expect.stringContaining("Unnamed client"),
    ]);
    expect(container.textContent).toContain("Unnamed client");
    expect(container.querySelector("a")?.textContent).toBe("Unnamed client");
  });

  it("shows hostile names as plain text and links only a real contact id", () => {
    const hostile = '<img src=x onerror="alert(1)"> javascript:alert(2)';
    const { container } = show("list_top_clients", clients([hostile, "B"]));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    const hrefs = [...container.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toEqual([`/contacts/${ID}`]);
    expect(container.textContent).toContain(hostile.slice(0, 20));
  });

  it("unpaid card prints the tool's totals and the ageing bucket names", () => {
    const { container } = show("list_unpaid_invoices", unpaid);
    const text = container.textContent ?? "";
    expect(text).toContain("As of Jul 15, 2026");
    expect(text).toContain("500,00");
    expect(text).toContain("200,00");
    expect(text).toContain("Not due");
    expect(text).toContain("300,00");
  });

  it("unpaid card says 'on' in Greek, not 'until', and never cuts a client name, due date or bucket", () => {
    const long = "Μεγάλη Εταιρεία ".repeat(8).trim();
    const { container } = show(
      "list_unpaid_invoices",
      {
        ...unpaid,
        ageing: [{ bucket: "overdue_over_90", total: 200, count: 1 }],
        invoices: [{ ...unpaid.invoices[0], client: long }],
      },
      { messages: el, locale: "el" },
    );
    expect(container.textContent).toContain("Στις 15 Ιουλ 2026");
    expect(container.textContent).not.toContain("Έως 15");
    expect(container.querySelector("[class*=truncate]")).toBeNull();
    const li = container.querySelectorAll("ul")[1].querySelector("li")!;
    const lines = Array.from(li.querySelectorAll("span.block"));
    expect(lines[0].textContent).toContain(long);
    expect(lines[1].textContent).toMatch(/10 Ιουλ 2026/);
  });

  it("unpaid card shows at most 5 rows and says how many are left", () => {
    const { container } = show("list_unpaid_invoices", {
      ...unpaid,
      totals: { ...unpaid.totals, count: 7 },
      invoices: Array.from({ length: 7 }, (_, i) => ({
        ...unpaid.invoices[0],
        id: `00000000-0000-4000-8000-00000000000${i}`,
        number: `INV-${i}`,
      })),
    });
    const shown = [...container.querySelectorAll("a")].filter((l) =>
      (l.textContent ?? "").startsWith("INV-"),
    );
    expect(shown).toHaveLength(5);
    expect(container.textContent).toContain("2 more invoices not shown");
  });

  it("unpaid card counts the invoices not shown from the total, not the page", () => {
    const { container } = show("list_unpaid_invoices", {
      ...unpaid,
      totals: { ...unpaid.totals, count: 9 },
      page: { total: 2 },
    });
    expect(container.textContent).toContain("8 more invoices not shown");
  });

  it("unpaid card shows ageing bars, rows with fallbacks and a link by uuid", () => {
    const { container } = show("list_unpaid_invoices", unpaid);
    const text = container.textContent ?? "";
    expect(has(container, "tool-bar-rows")).toBe(true);
    expect(text).toContain("No number");
    expect(text).toContain("Unnamed client");
    expect(text).toContain("1 more invoice not shown");
    expect(text).not.toContain("Over 90 days");
    expect(
      [...container.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual([`/invoices/${ID}`, `/invoices/${ID}`]);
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
      ["no output", "list_top_clients", null],
      ["a string output", "list_unpaid_invoices", "boom"],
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
    ["\u3164", "Unnamed"],
    ["\u00ad", "Unnamed"],
    ["\u034f", "Unnamed"],
    ["\u180e", "Unnamed"],
    [" \u3164 \u034f ", "Unnamed"],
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
