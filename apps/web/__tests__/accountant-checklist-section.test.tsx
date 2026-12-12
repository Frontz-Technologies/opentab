// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { MonthChecklist } from "@/lib/accountant-package";

vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key}:${values.count}`,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => (
    <a href={href as string} {...rest}>
      {children as React.ReactNode}
    </a>
  ),
}));

import { ChecklistSection } from "@/app/(app)/accountant/checklist-section";

function checklist(
  exceptionCount: number,
  extra: Partial<MonthChecklist> = {},
): MonthChecklist {
  return {
    period: "2026-03",
    counts: {
      issued: 1,
      received: 1,
      missing: 0,
      unavailable: 0,
      unmatched: 0,
    },
    missing: [],
    unmatched: [],
    exceptions: Array.from({ length: exceptionCount }, (_, i) => ({
      kind: "expense_missing_category",
      expenseId: `e-${i}`,
      invoiceId: null,
      inboundDocumentId: null,
      flagId: null,
      date: "2026-03-10",
    })) as unknown as MonthChecklist["exceptions"],
    ...extra,
  };
}

async function show(c: MonthChecklist) {
  render(await ChecklistSection({ checklist: c }));
}

describe("ChecklistSection", () => {
  afterEach(cleanup);

  it("says that cancelled and draft documents are left out", async () => {
    await show(checklist(0));
    expect(screen.getByText("checklist.leftOut")).toBeTruthy();
  });

  it("lists 20 items to review and links to the rest", async () => {
    await show(checklist(300));
    const list = screen.getByTestId("accountant-exceptions");
    expect(list.querySelectorAll("li")).toHaveLength(20);
    const more = screen.getByTestId("accountant-exceptions-more");
    expect(more.textContent).toBe("checklist.andMore:280");
    expect(more.getAttribute("href")).toBe("/expenses?needs=any");
    expect(screen.queryByTestId("accountant-inbox-more")).toBeNull();
  });

  it("sends hidden flags and source records to the Inbox, expenses to Expenses", async () => {
    const c = checklist(0);
    const row = (kind: string, i: number) => ({
      kind,
      expenseId: kind.startsWith("expense_") ? `e-${i}` : null,
      invoiceId: null,
      inboundDocumentId: null,
      flagId: null,
      date: "2026-03-10",
    });
    c.exceptions = [
      ...Array.from({ length: 20 }, (_, i) =>
        row("expense_missing_category", i),
      ),
      row("expense_missing_vat", 20),
      row("open_flag", 21),
      row("unprocessed_source_record", 22),
    ] as unknown as MonthChecklist["exceptions"];
    await show(c);
    const expenses = screen.getByTestId("accountant-exceptions-more");
    expect(expenses.textContent).toBe("checklist.andMore:1");
    expect(expenses.getAttribute("href")).toBe("/expenses?needs=any");
    const inbox = screen.getByTestId("accountant-inbox-more");
    expect(inbox.textContent).toBe("checklist.andMore:2");
    expect(inbox.getAttribute("href")).toBe(
      "/inbox?from=2026-03-01&to=2026-03-31",
    );
  });

  it("counts a hidden expense with two issues once", async () => {
    const c = checklist(20);
    const hidden = (kind: string) => ({
      kind,
      expenseId: "e-both",
      invoiceId: null,
      inboundDocumentId: null,
      flagId: null,
      date: "2026-03-10",
    });
    c.exceptions = [
      ...c.exceptions,
      hidden("expense_missing_category"),
      hidden("expense_missing_vat"),
    ] as unknown as MonthChecklist["exceptions"];
    await show(c);
    expect(screen.getByTestId("accountant-exceptions-more").textContent).toBe(
      "checklist.andMore:1",
    );
  });

  it("shows no more-link when everything fits", async () => {
    await show(checklist(20));
    expect(
      screen.getByTestId("accountant-exceptions").querySelectorAll("li"),
    ).toHaveLength(20);
    expect(screen.queryByTestId("accountant-exceptions-more")).toBeNull();
  });

  const record = {
    section: "unmatched",
    documentType: "source-record",
    documentId: "r-1",
    date: "2026-03-05",
    counterparty: "Supplier X",
    number: "CN-77",
  } as const;

  it("lists unmatched records with a name and a link, never 'all good'", async () => {
    await show(
      checklist(0, {
        counts: {
          issued: 0,
          received: 0,
          missing: 0,
          unavailable: 0,
          unmatched: 1,
        },
        unmatched: [record],
      }),
    );
    const list = screen.getByTestId("accountant-unmatched");
    expect(list.textContent).toContain("Supplier X CN-77");
    expect(list.querySelector("a")?.getAttribute("href")).toBe("/inbox");
    expect(screen.queryByText("checklist.allGood")).toBeNull();
    expect(screen.queryByText("checklist.empty")).toBeNull();
  });

  it("shows invoices without an available file as one count", async () => {
    await show(
      checklist(0, {
        counts: {
          issued: 300,
          received: 0,
          missing: 0,
          unavailable: 300,
          unmatched: 0,
        },
      }),
    );
    expect(screen.getByTestId("accountant-unavailable").textContent).toBe(
      "checklist.unavailable:300",
    );
    expect(screen.queryByTestId("accountant-missing")).toBeNull();
  });

  it("lists 20 documents to check and links to the rest", async () => {
    await show(
      checklist(0, {
        unmatched: Array.from({ length: 25 }, (_, i) => ({
          documentType: "source-record",
          documentId: `d-${i}`,
          date: "2026-03-10",
          counterparty: null,
          number: null,
        })) as unknown as MonthChecklist["unmatched"],
      }),
    );
    const list = screen.getByTestId("accountant-unmatched");
    expect(list.querySelectorAll("li")).toHaveLength(20);
    const more = screen.getByTestId("accountant-unmatched-more");
    expect(more.textContent).toBe("checklist.andMore:5");
    expect(more.getAttribute("href")).toBe(
      "/inbox?from=2026-03-01&to=2026-03-31",
    );
  });
});
