// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../messages/en.json";
import el from "../messages/el.json";
import es from "../messages/es.json";
import { ToolResultCard } from "../components/ai/tool-results";
import { GenericToolCard } from "../components/ai/tool-results/generic-card";
import type { GenericCard } from "../components/ai/tool-results/generic-views";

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
const HOSTILE = '<img src=x onerror="alert(1)"> javascript:alert(2)';

const meta = {
  currency: "EUR",
  timeZone: "Europe/Athens",
  asOfDate: "2026-07-15",
  basis: { dateField: "expense_date", amounts: "net_excl_vat" },
  sources: [],
  sourceCount: 2,
  lastSynced: "2026-07-14T08:30:00.000Z",
  caveats: [
    { code: "missing_vat_is_a_guess", text: "English only" },
    { code: "a_code_from_a_newer_tool", text: "Shown as sent" },
  ],
};
const period = { start: "2026-01-01", end: "2026-03-31" };

const expenses = {
  period,
  total: 12345.67,
  expenseCount: 4,
  comparison: {
    start: "2025-01-01",
    end: "2025-03-31",
    total: 100,
    deltaPercent: null,
  },
  categories: [
    { categoryId: "c1", name: HOSTILE, total: 10000 },
    { categoryId: "c2", name: "", total: 2000.67 },
  ],
  uncategorised: { total: 345 },
  otherTotal: 0,
  meta,
};

const exceptions = {
  period,
  counts: { distinctExpenses: 12 },
  expenses: [
    {
      id: ID,
      number: "E-1",
      supplier: HOSTILE,
      total: 50.5,
      issues: ["missing_receipt", "open_flag"],
    },
    { id: "not-a-uuid", number: "", supplier: null, total: 1, issues: [] },
  ],
  page: { total: 12 },
  meta,
};

const sync = {
  connectors: [
    { kind: "mailbox", state: "ok", lastSuccessAt: "2026-07-14T08:30:00.000Z" },
    { kind: "mailbox", state: "never_synced", lastSuccessAt: null },
  ],
  summary: { configured: 2, neverSynced: 1, withErrors: 0 },
  meta,
};

const search = {
  documents: [
    {
      type: "invoice",
      id: ID,
      date: "2026-02-03",
      number: "A-7",
      counterparty: HOSTILE,
      amount: "1234.50",
      currency: "EUR",
    },
    {
      type: "source",
      id: ID,
      date: null,
      number: null,
      counterparty: null,
      amount: "9.00",
      currency: null,
    },
    {
      type: "source",
      id: ID,
      date: null,
      number: "N-1",
      counterparty: null,
      amount: null,
      currency: null,
    },
  ],
  meta,
};

function show(toolName: string, output: unknown, messages = en, locale = "en") {
  const errors: string[] = [];
  const view = render(
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      onError={(e) => errors.push(e.message)}
    >
      <ToolResultCard toolName={toolName} output={output} fallback={FALLBACK} />
    </NextIntlClientProvider>,
  );
  return { ...view, errors };
}

describe("expense breakdown card", () => {
  it("shows the exact total, a chart, and plain-text category names", () => {
    const { container } = show("get_expense_breakdown", expenses);
    const text = container.textContent ?? "";
    expect(text).toContain("12.345,67");
    expect(text).not.toMatch(/\dK\b|\dM\b/);
    expect(text).toContain("expense date");
    expect(
      container.querySelector('[data-testid="tool-bar-rows"]'),
    ).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(text).toContain("Unnamed category");
  });
});

describe("expense breakdown rows", () => {
  it("shows the uncategorised and the other-categories rows, and none when zero", () => {
    const rows = (out: unknown) =>
      [
        ...show("get_expense_breakdown", out).container.querySelectorAll(
          '[data-testid="tool-bar-rows"] li',
        ),
      ].map((li) => li.textContent ?? "");
    const withOther = rows({ ...expenses, otherTotal: 50 });
    expect(
      withOther.some((r) => r.includes("No category") && r.includes("345,00")),
    ).toBe(true);
    expect(
      withOther.some(
        (r) => r.includes("Other categories") && r.includes("50,00"),
      ),
    ).toBe(true);
    const none = rows({ ...expenses, uncategorised: { total: 0 } }).join("|");
    expect(none).not.toContain("No category");
    expect(none).not.toContain("Other categories");
  });
});

describe("generic card row text", () => {
  it("translates issue kinds, sync kind, state and time, and the search type", () => {
    const ex = show("list_expense_exceptions", exceptions).container;
    expect(ex.textContent).toContain("no receipt");
    expect(ex.textContent).toContain("open flag");
    const sy = show("get_sync_status", sync).container.textContent ?? "";
    expect(sy).toContain("Mailbox");
    expect(sy).toContain("Last run finished");
    expect(sy).toContain("Not synced yet");
    expect(sy).toMatch(/11:30/);
    const se = show("search_documents", search).container.textContent ?? "";
    expect(se).toContain("Invoice");
    expect(se).toContain("Unmatched record");
  });

  it("lays figures out by the card width, and keeps each figure on one line", () => {
    const { container } = show("get_sync_status", sync);
    const dl = container.querySelector("dl")!;
    expect(dl.className).toContain("grid-cols-1");
    expect(dl.className).toContain("@md:grid-cols-2");
    expect(dl.className).not.toMatch(/(^|\s)(sm|md|lg):/);
    expect(dl.querySelector("dd span")?.className).toContain(
      "whitespace-nowrap",
    );
  });

  it("shows a search row's date in the language's date format, never as ISO", () => {
    const en2 = show("search_documents", search).container.textContent ?? "";
    expect(en2).toContain("Feb 3, 2026");
    expect(en2).not.toContain("2026-02-03");
    const el2 = render(
      <NextIntlClientProvider locale="el" messages={el}>
        <ToolResultCard
          toolName="search_documents"
          output={search}
          fallback={FALLBACK}
        />
      </NextIntlClientProvider>,
    ).container.textContent;
    expect(el2).toContain("3 Φεβ 2026");
    expect(el2).not.toContain("2026-02-03");
  });
});

describe("generic card", () => {
  it.each([
    ["list_expense_exceptions", exceptions, "Expenses to check"],
    ["get_sync_status", sync, "Connector sync"],
    ["search_documents", search, "Documents found"],
  ])(
    "%s renders in en, el and es without a missing string",
    (tool, out, title) => {
      for (const [messages, locale] of [
        [en, "en"],
        [el, "el"],
        [es, "es"],
      ] as const) {
        const { container, errors } = show(tool, out, messages, locale);
        expect(
          container.querySelector('[data-testid="tool-card"]'),
        ).not.toBeNull();
        expect(errors).toEqual([]);
        if (locale === "en") expect(container.textContent).toContain(title);
      }
    },
  );

  it("shows the amounts basis only on cards about amounts", () => {
    const basis = /by (expense|issue) date/;
    for (const [tool, out] of [
      ["get_sync_status", sync],
      ["search_documents", search],
    ] as const) {
      expect(show(tool, out).container.textContent).not.toMatch(basis);
    }
    for (const [tool, out] of [
      ["list_expense_exceptions", exceptions],
    ] as const) {
      expect(show(tool, out).container.textContent).toMatch(basis);
    }
  });

  it("shows book text as plain text and links only real record ids", () => {
    for (const [tool, out] of [
      ["list_expense_exceptions", exceptions],
      ["search_documents", search],
    ] as const) {
      const { container } = show(tool, out);
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toContain(HOSTILE.slice(0, 20));
      const hrefs = [...container.querySelectorAll("a")].map((a) =>
        a.getAttribute("href"),
      );
      expect(hrefs).toEqual([
        tool === "search_documents" ? `/invoices/${ID}` : `/expenses/${ID}`,
      ]);
    }
  });

  it("translates a known caveat and shows an unknown one as sent", () => {
    const { container } = show("list_expense_exceptions", exceptions, el, "el");
    const text = container.textContent ?? "";
    expect(text).toContain("εικασία");
    expect(text).not.toContain("English only");
    expect(text).toContain("Shown as sent");
  });

  it("prints the tool's figures: counts, row amounts and search amounts", () => {
    const sy = show("get_sync_status", sync).container;
    const figure = (c: HTMLElement, label: string) =>
      [...c.querySelectorAll("dt")].find((dt) => dt.textContent === label)
        ?.nextElementSibling?.textContent;
    expect(figure(sy, "Connectors")).toBe("2");
    expect(figure(sy, "With errors")).toBe("0");
    expect(figure(sy, "Never synced")).toBe("1");
    const ex = show("list_expense_exceptions", exceptions).container;
    expect(figure(ex, "Expenses with a problem")).toBe("12");
    expect(ex.textContent).toContain("50,50");
    expect(show("search_documents", search).container.textContent).toContain(
      "1.234,50",
    );
  });

  it("shows a document without an amount as a row with no figure", () => {
    const { container, errors } = show("search_documents", search);
    expect(errors).toEqual([]);
    expect(container.querySelector('[data-testid="fallback"]')).toBeNull();
    const rows = [...container.querySelectorAll("ul li")].filter((li) =>
      (li.textContent ?? "").includes("N-1"),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).not.toMatch(/\d,\d\d|null|undefined/);
  });

  it("shows each caveat once, translated, on every card", () => {
    for (const [tool, out] of [
      ["get_expense_breakdown", expenses],
      ["list_expense_exceptions", exceptions],
    ] as const) {
      const text = show(tool, out).container.textContent ?? "";
      expect(text.split("are a guess").length - 1).toBe(1);
      expect(text).toContain("Shown as sent");
    }
  });

  it("says how many rows are not shown", () => {
    const { container } = show("list_expense_exceptions", {
      ...exceptions,
      expenses: Array.from({ length: 12 }, (_, i) => ({
        ...exceptions.expenses[1],
        number: `E-${i}`,
      })),
    });
    expect(container.querySelectorAll("li").length).toBeGreaterThan(0);
    expect(container.textContent).toContain("2 more rows not shown");
  });

  it("puts 'rough estimate' beside a figure marked as an estimate", () => {
    const data: GenericCard = {
      title: "exceptions.title",
      figures: [
        {
          label: "exceptions.expenses",
          cell: { kind: "money", amount: 1500, currency: "EUR" },
          estimate: true,
        },
        { label: "sync.configured", cell: { kind: "count", value: 3 } },
      ],
      rows: [],
      notes: [],
      meta: { ...meta, caveats: [] },
    };
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={en}>
        <GenericToolCard data={data} />
      </NextIntlClientProvider>,
    );
    const [first, second] = [...container.querySelectorAll("dd")];
    expect(first.textContent).toContain("1.500,00");
    expect(first.textContent).toContain("rough estimate");
    expect(second.textContent).not.toContain("rough estimate");
  });

  it("falls back to the plain card when a stored result no longer matches", () => {
    for (const [tool, out] of [
      ["list_expense_exceptions", { ...exceptions, period: "2026" }],
      ["list_expense_exceptions", { ...exceptions, expenses: "x" }],
      ["get_sync_status", null],
      ["search_documents", { documents: [{ type: "gone" }], meta }],
      ["get_expense_breakdown", { ...expenses, total: "12" }],
    ] as const) {
      const { container } = show(tool, out);
      expect(
        container.querySelector('[data-testid="fallback"]'),
      ).not.toBeNull();
    }
  });
});
