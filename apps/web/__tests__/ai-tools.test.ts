import { beforeEach, describe, expect, it, vi } from "vitest";

const getRevenueMock = vi.fn();
const getRevenueByClientMock = vi.fn();
const getExpenseTotalMock = vi.fn();
const getExpensesByCategoryMock = vi.fn();
const getOutputVatMock = vi.fn();
const getInputVatMock = vi.fn();
const getOutstandingMock = vi.fn();
const createDraftInvoiceMock = vi.fn();
const createDraftExpenseMock = vi.fn();

vi.mock("@/lib/reports/queries", () => ({
  getRevenue: getRevenueMock,
  getRevenueByClient: getRevenueByClientMock,
  getExpenseTotal: getExpenseTotalMock,
  getExpensesByCategory: getExpensesByCategoryMock,
  getOutputVat: getOutputVatMock,
  getInputVat: getInputVatMock,
  getOutstanding: getOutstandingMock,
}));

vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: createDraftInvoiceMock,
}));

vi.mock("@/lib/expenses/draft-expenses", () => ({
  createDraftExpense: createDraftExpenseMock,
}));

describe("AI tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("builds report-backed read tools", async () => {
    getRevenueMock.mockResolvedValue({ total: 24800, count: 12 });
    getRevenueByClientMock.mockResolvedValue([
      { displayName: "Acme Corp", total: 8400 },
      { displayName: "TechStart GmbH", total: 6200 },
    ]);
    getExpenseTotalMock.mockResolvedValue({ total: 9000, count: 6 });
    getExpensesByCategoryMock.mockResolvedValue([
      { category: "Software", total: 5000 },
      { category: "Travel", total: 4000 },
    ]);
    getOutputVatMock.mockResolvedValue([
      { rate: 24, vatAmount: 1200, taxableBase: 5000, label: "24%" },
    ]);
    getInputVatMock.mockResolvedValue([
      { rate: 24, vatAmount: 600, taxableBase: 2500, label: "24%" },
    ]);
    getOutstandingMock.mockResolvedValue({
      total: 3000,
      overdueTotal: 1200,
      count: 4,
      overdueCount: 2,
    });

    const { createTools } = await import("@/lib/ai/tools");
    const tools = createTools("org-1", { role: "owner" });

    expect(tools).toHaveProperty("getRevenueSummary");
    expect(tools).toHaveProperty("getExpenseSummary");
    expect(tools).toHaveProperty("getVatSummary");
    expect(tools).toHaveProperty("getOutstandingInvoices");

    const revenue = (await tools.getRevenueSummary.execute(
      { period: "year", year: 2026 },
      { toolCallId: "tool-1", messages: [] },
    )) as {
      total: number;
      invoiceCount: number;
      topClients: Array<{ name: string; total: number }>;
    };
    const expenses = (await tools.getExpenseSummary.execute(
      { period: "year", year: 2026 },
      { toolCallId: "tool-2", messages: [] },
    )) as {
      total: number;
      expenseCount: number;
      byCategory: Array<{ category: string; total: number }>;
    };
    const vat = (await tools.getVatSummary.execute(
      { period: "year", year: 2026 },
      { toolCallId: "tool-3", messages: [] },
    )) as {
      outputVat: number;
      inputVat: number;
      netPayable: number;
    };
    const outstanding = (await tools.getOutstandingInvoices.execute(
      { daysOverdue: 30 },
      { toolCallId: "tool-4", messages: [] },
    )) as {
      totalOutstanding: number;
      count: number;
      overdueCount: number;
    };

    expect(revenue).toMatchObject({
      total: 24800,
      invoiceCount: 12,
    });
    expect(revenue.topClients).toEqual(
      expect.arrayContaining([{ name: "Acme Corp", total: 8400 }]),
    );
    expect(expenses).toMatchObject({
      total: 9000,
      expenseCount: 6,
    });
    expect(expenses.byCategory).toEqual(
      expect.arrayContaining([{ category: "Software", total: 5000 }]),
    );
    expect(vat).toMatchObject({
      outputVat: 1200,
      inputVat: 600,
      netPayable: 600,
    });
    expect(outstanding).toMatchObject({
      totalOutstanding: 3000,
      count: 4,
      overdueCount: 2,
    });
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

    const ownerTools = createTools("org-1", { role: "owner" });
    const accountantTools = createTools("org-1", { role: "accountant" });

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
    const tools = createTools("org-1", { role: "owner" });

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
    const tools = createTools("org-1", { role: "owner" });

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
