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

function checklist(exceptionCount: number): MonthChecklist {
  return {
    period: "2026-03",
    counts: { issued: 1, received: 1, missing: 0 },
    missing: [],
    exceptions: Array.from({ length: exceptionCount }, (_, i) => ({
      kind: "expense_missing_category",
      expenseId: `e-${i}`,
      invoiceId: null,
      inboundDocumentId: null,
      flagId: null,
      date: "2026-03-10",
    })) as unknown as MonthChecklist["exceptions"],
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
    expect(more.getAttribute("href")).toBe(
      "/documents?tab=todo&from=2026-03-01&to=2026-03-31",
    );
  });

  it("shows no more-link when everything fits", async () => {
    await show(checklist(20));
    expect(
      screen.getByTestId("accountant-exceptions").querySelectorAll("li"),
    ).toHaveLength(20);
    expect(screen.queryByTestId("accountant-exceptions-more")).toBeNull();
  });
});
