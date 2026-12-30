import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { buildToolContext } from "./helpers/tool-catalogue-db";

// A wrong line in a draft tool call stops at the tool's input check, before the
// approval step, with an error that names the line and the field.

const { createDraftInvoiceMock, proposeMock } = vi.hoisted(() => ({
  createDraftInvoiceMock: vi.fn(),
  proposeMock: vi.fn(),
}));

vi.mock("@/lib/reports/queries", () => ({}));
vi.mock("@/lib/invoicing/draft-invoices", () => ({
  createDraftInvoice: createDraftInvoiceMock,
}));
vi.mock("@/lib/capabilities", async (original) => ({
  ...(await original<typeof import("@/lib/capabilities")>()),
  propose: proposeMock,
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
const good = { name: "Paper", quantity: 2, unitPrice: 10, taxRate: 24 };
const invoice = (items: unknown[]) => ({
  contactId: CONTACT,
  issueDate: "2026-04-13",
  items,
});
const expense = (items: unknown[]) => ({
  expenseDate: "2026-04-13",
  contactName: "Paper shop",
  items,
});

async function tools() {
  const { createTools } = await import("@/lib/ai/tools");
  return createTools(ctx, { role: "owner" }) as unknown as Record<
    "createDraftInvoice" | "bookExpense",
    {
      inputSchema: {
        jsonSchema: unknown;
        validate: (v: unknown) => Promise<{
          success: boolean;
          error?: Error;
          value?: unknown;
        }>;
      };
    }
  >;
}

/** What the model is told after it calls `name` with `input`. */
async function modelSees(name: string, input: unknown) {
  const model = new MockLanguageModelV4({
    doGenerate: async () =>
      ({
        content: [
          {
            type: "tool-call",
            toolCallId: "call-1",
            toolName: name,
            input: JSON.stringify(input),
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1 },
          outputTokens: { total: 1, text: 1 },
        },
        warnings: [],
      }) as never,
  });
  const { createTools } = await import("@/lib/ai/tools");
  const result = await generateText({
    model,
    prompt: "go",
    tools: createTools(ctx, { role: "owner" }),
    toolApproval: {
      createDraftInvoice: "user-approval",
    },
  } as never);
  return result.content as Array<{
    type: string;
    error?: unknown;
    toolName?: string;
  }>;
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

beforeEach(() => {
  vi.resetAllMocks();
  proposeMock.mockResolvedValue({ status: "pending", id: "p-1" });
});

describe.each([
  ["createDraftInvoice", invoice],
  ["bookExpense", expense],
] as const)("%s input check", (name, build) => {
  it.each([
    ["taxRate", { ...good, taxRate: undefined }, "taxRate"],
    ["taxRate", { ...good, taxRate: null }, "taxRate"],
    ["taxRate", { ...good, taxRate: "" }, "taxRate"],
    ["unitPrice", { ...good, unitPrice: undefined }, "unitPrice"],
    ["unitPrice", { ...good, unitPrice: 0.9975 }, "unitPrice"],
    ["quantity", { ...good, quantity: undefined }, "quantity"],
    ["quantity", { ...good, quantity: 0.00001 }, "quantity"],
    ["quantity", { ...good, quantity: "" }, "quantity"],
    ["taxRate", { ...good, taxRate: 1000 }, "taxRate"],
    ["name", { ...good, name: " " }, "name"],
  ])("names line 2 and the %s for %j", async (_f, bad, field) => {
    const t = await tools();
    const result = await t[name].inputSchema.validate(build([good, bad]));
    expect(result.success).toBe(false);
    const message = text(result.error);
    expect(message).toContain("Line 2");
    expect(message).toContain(field);
    expect(message).not.toContain("Line 1");
    expect(message).toMatch(/ask the user/i);
  });

  it("tells the model to retry a bad format, not to ask the user", async () => {
    const t = await tools();
    const result = await t[name].inputSchema.validate(
      build([{ ...good, taxRate: "24%" }]),
    );
    const message = text(result.error);
    expect(message).toMatch(/Line 1[^\n]*taxRate/);
    expect(message).toMatch(/gave a value in this conversation.*call .*again/i);
    // The false-claim rule is said once, in the system prompt.
    expect(message).not.toMatch(/never say that the user/i);
    expect(message).toContain("24, not 24%");
    expect(message).toContain("YYYY-MM-DD");
    expect(message).toMatch(/leave out .*empty/i);
    expect(message).toMatch(/only .*missing or unclear/i);
    expect(message).toMatch(/user's language/i);
    expect(message).toMatch(/not .*field names/i);
    expect(message).not.toMatch(/Ask the user for the missing or wrong/);
  });

  it("says what is missing for a missing rate", async () => {
    const t = await tools();
    const result = await t[name].inputSchema.validate(
      build([{ ...good, taxRate: undefined }]),
    );
    const message = text(result.error);
    expect(message).toMatch(/Line 1[^\n]*taxRate[^\n]*missing/);
    expect(message).toMatch(/only .*missing or unclear/i);
  });

  it("names every wrong field of every wrong line", async () => {
    const t = await tools();
    const result = await t[name].inputSchema.validate(
      build([
        { ...good, unitPrice: null },
        good,
        { ...good, taxRate: undefined, quantity: "x" },
      ]),
    );
    const message = text(result.error);
    expect(message).toMatch(/Line 1[^\n]*unitPrice/);
    expect(message).toMatch(/Line 3[^\n]*quantity/);
    expect(message).toMatch(/Line 3[^\n]*taxRate/);
  });

  it("reads zero as zero and hands on decimal text", async () => {
    const t = await tools();
    const result = await t[name].inputSchema.validate(
      build([{ ...good, taxRate: 0, unitPrice: "0", quantity: 1.5 }]),
    );
    expect(result.success).toBe(true);
    const item = (result.value as { items: Array<Record<string, unknown>> })
      .items[0];
    expect(item).toMatchObject({
      taxRate: "0",
      unitPrice: "0",
      quantity: "1.5",
    });
  });

  it("stops before the approval step: no approval asked, nothing created", async () => {
    const seen = await modelSees(
      name,
      build([{ ...good, taxRate: undefined }]),
    );
    expect(seen.map((p) => p.type)).not.toContain("tool-approval-request");
    const failed = seen.find((p) => p.type === "tool-error");
    expect(failed).toBeTruthy();
    expect(text(failed?.error)).toMatch(/Line 1[^\n]*taxRate/);
    expect(createDraftInvoiceMock).not.toHaveBeenCalled();
    expect(proposeMock).not.toHaveBeenCalled();
  });

  it("asks the person when every line is fine", async () => {
    const seen = await modelSees(name, build([good]));
    // The invoice pauses for approval; the expense stores a proposal.
    if (name === "bookExpense") expect(proposeMock).toHaveBeenCalledTimes(1);
    else expect(seen.map((p) => p.type)).toContain("tool-approval-request");
  });
});

describe("createDraftInvoice other fields", () => {
  it.each([
    ["null", null],
    ["a day-first date", "24/12/2026"],
  ])(
    "a due date of %s is told to be left out or dated YYYY-MM-DD",
    async (_w, dueDate) => {
      const t = await tools();
      const result = await t.createDraftInvoice.inputSchema.validate({
        ...invoice([good]),
        dueDate,
      });
      expect(result.success).toBe(false);
      const message = text(result.error);
      expect(message).toContain("dueDate");
      expect(message).toContain("YYYY-MM-DD");
      expect(message).toMatch(/leave out .*empty/i);
    },
  );

  it("points to the contact search when a name is given for the id", async () => {
    const t = await tools();
    const result = await t.createDraftInvoice.inputSchema.validate({
      ...invoice([good]),
      contactId: "Acme Ltd",
    });
    const message = text(result.error);
    expect(message).toContain("contactId");
    expect(message).toContain("search(contact)");
    expect(message).toMatch(/never invent an id/i);
    expect(message).not.toMatch(/no lookup/i);
    expect(message).toMatch(/name is not/i);
  });
});

describe("an expense linked to a contact", () => {
  const linked = (over: Record<string, unknown>) => ({
    expenseDate: "2026-04-13",
    items: [good],
    contactId: CONTACT,
    ...over,
  });

  it.each([
    ["contactName", { contactName: "Other Ltd" }],
    ["contactVatNumber", { contactVatNumber: "EL999999999" }],
  ])("refuses %s with a contactId, and saves nothing", async (field, over) => {
    const t = await tools();
    const result = await t.bookExpense.inputSchema.validate(linked(over));
    expect(result.success).toBe(false);
    const message = text(result.error);
    expect(message).toContain(
      `${field}: cannot be sent together with contactId`,
    );
    expect(message).toMatch(/Leave it out/);
    await expect(
      (t.bookExpense as any).execute(linked(over), {}),
    ).rejects.toThrow();
    expect(proposeMock).not.toHaveBeenCalled();
  });

  it("says up front in the field text that contactId excludes the name and tax number", async () => {
    const t = await tools();
    const props = (
      (await t.bookExpense.inputSchema.jsonSchema) as {
        properties: Record<string, { description?: string }>;
      }
    ).properties;
    expect(props.contactId.description).toMatch(
      /leave out contactName and contactVatNumber/i,
    );
    expect(props.contactName.description).toMatch(/not .*contactId/i);
  });

  it("accepts the contactId alone, and a name alone", async () => {
    const t = await tools();
    for (const input of [
      linked({}),
      { ...expense([good]), contactName: "Cafe", contactVatNumber: "1" },
    ]) {
      expect((await t.bookExpense.inputSchema.validate(input)).success).toBe(
        true,
      );
    }
  });
});

it("an empty items list is refused before the approval card", async () => {
  const t = await tools();
  for (const name of ["createDraftInvoice", "bookExpense"] as const) {
    const build = name === "createDraftInvoice" ? invoice : expense;
    const result = await t[name].inputSchema.validate(build([]));
    expect(result.success).toBe(false);
    expect(text(result.error)).toMatch(/items/);
  }
});

it("publishes its lines as number or text, with no default", async () => {
  const t = await tools();
  const schema = (await t.bookExpense.inputSchema.jsonSchema) as {
    properties: { items: { items: { required: string[] } } };
  };
  expect(schema.properties.items.items.required).toEqual(
    expect.arrayContaining(["quantity", "unitPrice", "taxRate"]),
  );
});
