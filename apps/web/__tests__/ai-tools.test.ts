import { beforeEach, describe, expect, it, vi } from "vitest";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { agentTools, buildToolContext } from "./helpers/tool-catalogue-db";

const { createDraftInvoiceMock, createDraftExpenseMock } = vi.hoisted(() => ({
  createDraftInvoiceMock: vi.fn(),
  createDraftExpenseMock: vi.fn(),
}));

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
  channel: "agent",
});

describe("AI tools", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("offers the shared tools for reading, and no write call among them", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    const names = Object.keys(createTools(ctx, { role: "owner" }));
    const shared = names.filter((n) => !n.startsWith("createDraft"));

    expect(shared.sort()).toEqual(["describe", "get", "report", "search"]);
    // The named tools of earlier versions are gone.
    for (const old of agentTools.map((t) => t.name))
      expect(names).not.toContain(old);
    expect(names).not.toContain("search_contacts");
  });

  it("offers search and get to every role, accountant included", async () => {
    const { createTools } = await import("@/lib/ai/tools");
    for (const role of ["owner", "member", "accountant"] as const) {
      expect(createTools(ctx, { role }), role).toHaveProperty("search");
      expect(createTools(ctx, { role }), role).toHaveProperty("get");
    }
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

    expect(createDraftInvoiceMock).toHaveBeenCalledWith(
      "org-1",
      {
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
      },
      DOCUMENT_READ_KINDS,
    );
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
      ctx.db,
      "org-1",
      expect.objectContaining({
        expenseDate: "2026-04-13",
        contactName: "Acme Free-Input Co",
      }),
    );
    expect(result).toMatchObject({ created: true, expenseId: "expense-1" });
  });
});
