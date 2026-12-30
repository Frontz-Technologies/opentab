import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: { org: { defaultCurrency: "EUR" } } as unknown,
  execute: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true, principal: { orgId: "org-1" } }),
  execute: h.execute,
}));
vi.mock("@/lib/books", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/books")>()),
  defaultDueDate: async () => null,
}));
vi.mock("@/lib/tenancy", () => ({
  inOrg: async (_identity: unknown, fn: (tx: null) => unknown) => fn(null),
}));

import {
  createAndPublishSale,
  createQuote,
  createSaleDraft,
} from "@/app/(app)/invoices/sale-form-actions";

const ID = "9a1b2c3d-1111-4222-8333-444455556666";
const form = {
  contactId: "3f1c0c52-6d0b-4a3e-9d4b-0e2b8d1f7a11",
  issueDate: "2026-12-01",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  attemptId: "7b0e2f64-1c1a-4f0e-8a55-2f0d6c1a9b33",
  lines: [
    {
      name: "Work",
      quantity: "2",
      unitPrice: "50.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
};
const quoteForm = { ...form, validUntil: "2026-12-31" };
const made = (over = {}) => ({
  ok: true,
  data: { id: ID, status: "draft", version: "3", replayed: false, ...over },
});

beforeEach(() => {
  h.session = { org: { defaultCurrency: "EUR" } };
  h.execute.mockReset();
});

describe("sale form actions", () => {
  it("refuses a user without write rights and calls nothing", async () => {
    h.session = null;
    expect(await createSaleDraft(form)).toEqual({
      ok: false,
      key: "noPermission",
      code: "forbidden",
    });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("refuses a counterparty snapshot and calls nothing", async () => {
    const result = await createSaleDraft({ ...form, counterpartyName: "A" });
    expect(result).toEqual({ ok: false, key: "generic" });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("saves a draft with the attempt id and no contact snapshot", async () => {
    h.execute.mockResolvedValue(made());
    expect(await createSaleDraft(form)).toEqual({ ok: true, id: ID });
    const [name, input] = h.execute.mock.calls[0];
    expect(name).toBe("create_invoice");
    expect(input.attemptId).toBe(form.attemptId);
    expect(input).not.toHaveProperty("counterpartyName");
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it("creates and issues in one call", async () => {
    h.execute.mockResolvedValue(made({ status: "unpaid" }));
    expect(await createAndPublishSale(form)).toEqual({ ok: true, id: ID });
    expect(h.execute.mock.calls[0][0]).toBe("create_issued_invoice");
  });

  it("brings a replayed draft to the new content with its version", async () => {
    h.execute
      .mockResolvedValueOnce(made({ replayed: true }))
      .mockResolvedValueOnce(made());
    expect(await createSaleDraft(form)).toEqual({ ok: true, id: ID });
    expect(h.execute).toHaveBeenCalledTimes(2);
    const [name, input] = h.execute.mock.calls[1];
    expect(name).toBe("update_invoice");
    expect(input.id).toBe(ID);
    expect(input.version).toBe("3");
    expect(input).not.toHaveProperty("attemptId");
    expect(input.lines).toHaveLength(1);
  });

  it("leaves an issued replay alone and says the first content stands", async () => {
    h.execute.mockResolvedValue(made({ status: "unpaid", replayed: true }));
    expect(await createAndPublishSale(form)).toEqual({
      ok: true,
      id: ID,
      firstContentKept: true,
    });
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it("names the saved draft when publishing a replayed attempt", async () => {
    h.execute.mockResolvedValue({
      ok: false,
      error: {
        code: "conflict",
        issues: [
          { path: "reason", message: "replayed_draft" },
          { path: "documentId", message: ID },
        ],
      },
    });
    expect(await createAndPublishSale(form)).toEqual({
      ok: false,
      key: "savedAsDraft",
      documentId: ID,
    });
  });

  it("names the 0% line that has no reason", async () => {
    h.execute.mockResolvedValue({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [
          { path: "reason", message: "exemption_reason_required" },
          { path: "line", message: "2" },
        ],
      },
    });
    expect(await createAndPublishSale(form)).toEqual({
      ok: false,
      key: "exemptionReason",
      line: 2,
    });
  });

  it("saves a quote draft with its validity and no due date", async () => {
    h.execute.mockResolvedValue(made());
    expect(await createQuote(quoteForm)).toEqual({ ok: true, id: ID });
    const [name, input] = h.execute.mock.calls[0];
    expect(name).toBe("create_quote");
    expect(input.validUntil).toBe(quoteForm.validUntil);
    expect(input).not.toHaveProperty("dueDate");
    expect(h.execute).toHaveBeenCalledTimes(1);
  });

  it("refuses a reader on a quote", async () => {
    h.session = null;
    expect(await createQuote(quoteForm)).toEqual({
      ok: false,
      key: "noPermission",
      code: "forbidden",
    });
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("brings a replayed quote draft to the new content with update_quote", async () => {
    h.execute
      .mockResolvedValueOnce(made({ replayed: true }))
      .mockResolvedValueOnce(made());
    expect(await createQuote(quoteForm)).toEqual({ ok: true, id: ID });
    expect(h.execute).toHaveBeenCalledTimes(2);
    const [name, input] = h.execute.mock.calls[1];
    expect(name).toBe("update_quote");
    expect(input.validUntil).toBe(quoteForm.validUntil);
    expect(input.id).toBe(ID);
    expect(input.version).toBe("3");
    expect(input).not.toHaveProperty("attemptId");
  });

  it("sends no rate for the own currency and keeps one for another", async () => {
    h.execute.mockResolvedValue(made());
    await createSaleDraft({ ...form, exchangeRate: "1" });
    await createSaleDraft({
      ...form,
      currencyCode: "USD",
      exchangeRate: "0.92",
    });
    expect(h.execute.mock.calls[0][1]).not.toHaveProperty("exchangeRate");
    expect(h.execute.mock.calls[1][1].exchangeRate).toBe("0.92");
  });
});
