import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: {} as unknown,
  run: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  authorizeSession: async () => h.session,
}));
vi.mock("@/lib/capabilities", () => ({
  contextForWeb: async () => ({ ctx: true }),
  runAction: h.run,
}));

const bill = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/app/(app)/expenses/[id]/bill-load", () => ({
  loadBill: async () => bill.current,
}));

const supplier = await import("@/app/(app)/expenses/bill-supplier-actions");
const actions = await import("@/app/(app)/expenses/bill-actions");

const ID = "6f1c2c3e-8f1b-4c55-9c36-1b9d9f0c2a11";

beforeEach(() => {
  h.session = {};
  h.run.mockReset();
  h.run.mockResolvedValue({ ok: true, data: {} });
});

describe("the buttons of the expense page", () => {
  it.each([
    ["voidBill", "void_bill"],
    ["voidSupplierCredit", "void_supplier_credit"],
    ["updateBill", "update_bill"],
    ["nameRecordSupplier", "name_record_supplier"],
    ["linkInboxFile", "link_inbox_file"],
    ["checkBillMatch", "check_bill_match"],
  ] as const)("%s is one call of %s", async (action, name) => {
    const input = { id: ID };
    await actions[action](input);
    expect(h.run.mock.calls).toEqual([[name, input]]);
  });

  it("records a payment on the bill with the attempt key", async () => {
    const input = { id: ID, paidOn: "2026-12-20", amount: "50.00" };
    await actions.recordBillPayment(input, "k-1");
    expect(h.run.mock.calls).toEqual([
      ["record_payment_bill", input, { idempotencyKey: "k-1" }],
    ]);
  });
});

describe("the supplier of an expense", () => {
  it.each([
    ["addSupplierContact", "add_supplier_contact"],
    ["findContactByTaxId", "find_contact_by_tax_id"],
    ["keepExpenseSupplier", "keep_expense_supplier"],
  ] as const)("%s is one call of %s", async (action, name) => {
    const input = { documentId: ID };
    await supplier[action](input);
    expect(h.run.mock.calls).toEqual([[name, input]]);
  });
});
