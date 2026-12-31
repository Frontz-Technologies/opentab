import { describe, it, expect, vi } from "vitest";
import { buildToolContext } from "./helpers/tool-catalogue-db";

// A draft whose line or total does not fit the stored amount is refused at the
// tool's input check, with a text the model can read and no id or SQL in it.

vi.mock("@/lib/reports/queries", () => ({}));
vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: vi.fn(),
}));
vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  propose: vi.fn(async () => ({ status: "pending", id: "p-1" })),
}));

const ctx = buildToolContext({
  userId: "user-1",
  locale: "en",
  orgId: "org-1",
  countryCode: "GR",
  baseCurrency: "EUR",
  role: "owner",
});

const CONTACT = "11111111-1111-4111-8111-111111111111";
const item = (
  quantity: number | string,
  unitPrice: number | string,
  taxRate = 0,
) => ({
  name: "Work",
  quantity,
  unitPrice,
  taxRate,
});
const invoice = (items: unknown[], usesInclusiveTax = false) => ({
  contactId: CONTACT,
  issueDate: "2026-04-13",
  usesInclusiveTax,
  items,
});
const expense = (items: unknown[], usesInclusiveTax = false) => ({
  expenseDate: "2026-04-13",
  contactName: "Paper shop",
  usesInclusiveTax,
  items,
});

async function validate(name: string, input: unknown) {
  const { createTools } = await import("@/lib/ai/tools");
  const tools = createTools(ctx, { role: "owner" }) as unknown as Record<
    string,
    {
      inputSchema: {
        validate: (v: unknown) => Promise<{ success: boolean; error?: Error }>;
      };
    }
  >;
  const r = await tools[name].inputSchema.validate(input);
  return { ok: r.success, text: r.error?.message ?? "" };
}

describe.each([
  ["createDraftInvoice", invoice],
  ["bookExpense", expense],
] as const)("%s amounts", (name, build) => {
  it("takes a line that just fits", async () => {
    expect((await validate(name, build([item(3, "3333333333.33")]))).ok).toBe(
      true,
    );
  });

  it("names the line whose amount is one cent over", async () => {
    const r = await validate(
      name,
      build([item(1, "1.00"), item(3, "3333333333.34")]),
    );
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Line 2: the amount of the line .* too large/m);
    expect(r.text).not.toContain("Line 1");
    expect(r.text).toContain("Nothing was created.");
    expect(r.text).not.toMatch(/amount_too_large|lineTotal|numeric/);
  });

  it("names the total when only the sum is too large", async () => {
    const r = await validate(
      name,
      build([item(1, "6000000000.00"), item(1, "6000000000.00")]),
    );
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Total: the total of all lines is too large/m);
    expect(r.text).not.toMatch(/^Line \d/m);
  });

  it("counts the VAT of a price without VAT", async () => {
    expect(
      (await validate(name, build([item(1, "9999999999.99", 0)]))).ok,
    ).toBe(true);
    const r = await validate(name, build([item(1, "9999999999.99", 1)]));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Line 1: the amount of the line/);
  });

  it("reads a price with VAT included as the line total", async () => {
    expect(
      (await validate(name, build([item(1, "9999999999.99", 24)], true))).ok,
    ).toBe(true);
    const r = await validate(name, build([item(2, "5000000000.00", 24)], true));
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Line 1: the amount of the line/);
  });
});
