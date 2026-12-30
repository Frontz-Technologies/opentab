import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BillFormValues } from "@/lib/entities";

const h = vi.hoisted(() => ({
  session: { org: { defaultCurrency: "EUR" } } as unknown,
  execute: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true }),
  execute: h.execute,
}));

const { createBillAction, updateBillAction } =
  await import("@/app/(app)/expenses/bill-actions");

const ID = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";
const form = (over: Partial<BillFormValues> = {}): BillFormValues => ({
  contactId: null,
  supplierName: "Acme",
  supplierTaxId: "",
  number: "",
  issueDate: "2026-12-14",
  currencyCode: "EUR",
  pricesIncludeTax: false,
  categoryId: null,
  notes: "",
  internalNotes: "",
  paidOn: null,
  attemptId: "0b9e0c57-52c4-4a55-9a5a-0f2f4b6d1c22",
  amountsMode: "recorded",
  lines: [
    {
      name: "Goods",
      quantity: "1",
      unitPrice: "100",
      netAmount: "100.00",
      vatAmount: "24.00",
      taxCategory: "standard",
      taxRate: "24",
    },
  ],
  ...over,
});
const edit = { id: ID, kind: "bill", version: "1", opened: form() };

beforeEach(() => {
  h.session = { org: { defaultCurrency: "EUR" } };
  h.execute.mockReset();
  h.execute.mockResolvedValue({ ok: true, data: { id: ID } });
});

describe("saving an expense", () => {
  it("refuses a printed total the lines do not add up to, new and edited", async () => {
    const wrong = form({ totalAsPrinted: "130.00" });
    const answer = { ok: false, key: "statedTotal", field: "totalAsPrinted" };
    expect(await createBillAction(wrong)).toEqual(answer);
    expect(await updateBillAction(wrong, edit)).toEqual(answer);
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("creates with a fitting total and says when an earlier save stands", async () => {
    h.execute.mockResolvedValue({
      ok: true,
      data: { id: ID, replayed: true },
    });
    expect(await createBillAction(form({ totalAsPrinted: "124.00" }))).toEqual({
      ok: true,
      id: ID,
      firstContentKept: true,
    });
    expect(h.execute.mock.calls[0][0]).toBe("create_bill");
  });

  it("sends only what changed, and nothing when nothing changed", async () => {
    expect(await updateBillAction(form(), edit)).toEqual({ ok: true, id: ID });
    expect(h.execute).not.toHaveBeenCalled();
    await updateBillAction(form({ internalNotes: "seen" }), edit);
    expect(h.execute.mock.calls[0].slice(0, 2)).toEqual([
      "update_bill",
      { internalNotes: "seen", id: ID, version: "1" },
    ]);
  });

  it("refuses a role that may not write", async () => {
    h.session = null;
    expect(await createBillAction(form())).toMatchObject({
      key: "noPermission",
    });
  });
});
