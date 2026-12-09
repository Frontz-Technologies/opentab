import { beforeEach, describe, expect, it, vi } from "vitest";
import { catalogueTools, buildToolContext } from "@/lib/tool-catalogue";

const createDraftInvoiceMock = vi.fn();
const createDraftExpenseMock = vi.fn();

vi.mock("@/lib/reports/queries", () => ({}));

vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: createDraftInvoiceMock,
}));

vi.mock("@/lib/expenses/draft-expenses", () => ({
  createDraftExpense: createDraftExpenseMock,
}));

const ctx = buildToolContext({
  userId: "user-1",
  locale: "en",
  orgId: "org-1",
  countryCode: "GR",
  baseCurrency: "EUR",
  role: "owner",
});

describe("AI tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("offers exactly the catalogue tools as read tools", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    const names = Object.keys(createTools(ctx, { role: "owner" }));
    const read = names.filter((n) => !n.startsWith("createDraft"));

    expect(
      read.filter((n) => catalogueTools.some((t) => t.name === n)),
    ).toEqual(catalogueTools.map((t) => t.name));
    expect(names).not.toContain("getRevenueSummary");
    expect(names).not.toContain("getOutstandingInvoices");
  });

  it("keeps catalogue names out of reach of country tools", async () => {
    const { getCountryProvider } = await import("@/lib/country");
    const catalogueNames = new Set(catalogueTools.map((t) => t.name));
    for (const code of ["GR", null]) {
      const provider = getCountryProvider(code);
      const names = [
        ...(provider.aiTools ?? []),
        ...provider.integrations.flatMap((i) => i.aiTools ?? []),
      ].map((t) => t.name);
      expect(names.filter((n) => catalogueNames.has(n))).toEqual([]);
    }
  });

  it("counts overdue invoices on the user's date, as the dashboard does", async () => {
    getOutstandingMock.mockResolvedValue({
      total: 0,
      overdueTotal: 0,
      count: 0,
      overdueCount: 0,
    });
    const { createTools } = await import("@/lib/ai/tools");
    const tools = createTools("org-1", { role: "owner", today: "2026-12-10" });
    await tools.getOutstandingInvoices.execute(
      {},
      { toolCallId: "tool-5", messages: [] },
    );
    expect(getOutstandingMock).toHaveBeenLastCalledWith("org-1", undefined, {
      today: "2026-12-10",
    });
  });

  it("exposes write tools only for non-accountant roles", async () => {
    const { createTools } = await import("@/lib/ai/tools");

    const ownerTools = createTools(ctx, { role: "owner" });
    const accountantTools = createTools(ctx, { role: "accountant" });

    expect(ownerTools).toHaveProperty("createDraftInvoice");
    expect(ownerTools).toHaveProperty("createDraftExpense");
    expect(accountantTools).not.toHaveProperty("createDraftInvoice");
    expect(accountantTools).not.toHaveProperty("createDraftExpense");
  });

  it("creates the draft invoice when the tool executes", async () => {
    createDraftInvoiceMock.mockResolvedValue({
      invoice: {
        id: "invoice-1",
        invoiceNumber: "INV-0001",
        total: "124.00",
      },
    });

    const { createTools } = await import("@/lib/ai/tools");
    const tools = createTools(ctx, { role: "owner" });

    const result = await (tools as any).createDraftInvoice.execute(
      {
        contactId: "11111111-1111-4111-8111-111111111111",
        issueDate: "2026-04-13",
        items: [
          {
            name: "Development",
            quantity: 1,
            unitPrice: 100,
            taxRate: 24,
          },
        ],
      },
      { toolCallId: "tool-2", messages: [] },
    );

    expect(createDraftInvoiceMock).toHaveBeenCalledWith("org-1", {
      contactId: "11111111-1111-4111-8111-111111111111",
      issueDate: "2026-04-13",
      dueDate: "",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      notes: "",
      terms: "",
      internalNotes: "",
      items: [
        {
          sortOrder: 0,
          name: "Development",
          description: "",
          quantity: "1",
          unitPrice: "100",
          unit: "",
          taxCategory: "standard",
          taxRate: "24",
        },
      ],
    });
    expect(result).toMatchObject({
      created: true,
      invoiceId: "invoice-1",
      invoiceNumber: "INV-0001",
    });
  });

  it("creates the draft expense when the tool executes", async () => {
    createDraftExpenseMock.mockResolvedValue({
      expense: { id: "expense-1", expenseNumber: "EXP-0001", total: "62.00" },
    });

    const { createTools } = await import("@/lib/ai/tools");
    const tools = createTools(ctx, { role: "owner" });

    const result = await (tools as any).createDraftExpense.execute(
      {
        expenseDate: "2026-04-13",
        contactName: "Acme Free-Input Co",
        items: [
          { name: "Office supplies", quantity: 1, unitPrice: 50, taxRate: 24 },
        ],
      },
      { toolCallId: "tool-3", messages: [] },
    );

    expect(createDraftExpenseMock).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        expenseDate: "2026-04-13",
        contactName: "Acme Free-Input Co",
      }),
    );
    expect(result).toMatchObject({ created: true, expenseId: "expense-1" });
  });
});

describe("summary tools with the user's date", () => {
  it("default to the user's month, not the UTC month", async () => {
    vi.resetAllMocks();
    getRevenueMock.mockResolvedValue({ total: 0, count: 0 });
    getRevenueByClientMock.mockResolvedValue([]);
    getExpenseTotalMock.mockResolvedValue({ total: 0, count: 0 });
    getExpensesByCategoryMock.mockResolvedValue([]);
    getOutputVatMock.mockResolvedValue([]);
    getInputVatMock.mockResolvedValue([]);
    const { createTools } = await import("@/lib/ai/tools");
    // 01:00 on 1 April in Athens is still 31 March in UTC; the user's day is 31 March.
    const tools = createTools("org-1", { role: "owner", today: "2025-03-31" });
    const options = { toolCallId: "tool-d", messages: [] };

    await tools.getRevenueSummary.execute({ period: "month" }, options);
    await tools.getExpenseSummary.execute({ period: "month" }, options);
    await tools.getVatSummary.execute({ period: "month" }, options);

    const days = (mock: typeof getRevenueMock) =>
      mock.mock.calls[0]
        .slice(1, 3)
        .map((d: Date) => d.toISOString().slice(0, 10));
    for (const mock of [
      getRevenueMock,
      getExpenseTotalMock,
      getOutputVatMock,
    ]) {
      expect(days(mock)).toEqual(["2025-03-01", "2025-03-31"]);
    }
  });
});
