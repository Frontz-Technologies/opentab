import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  auditEvents,
  contacts,
  documents,
  expenses,
  organisations,
  payments,
  proposals,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createTools } from "@/lib/ai/tools";
import { buildContext, createExecutor, registry } from "@/lib/capabilities";
import { getExpenseTotal } from "@/lib/reports";
import { ContactNotFoundError } from "@/lib/security";
import { ORG, USER, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The rate look-up opens its own scope: give it the test db.
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) => real.inOrg(who, fn, { ...options, base: db }),
  };
});

let db: Db;
let teardown: () => Promise<void>;

beforeEach(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
});
afterEach(async () => {
  await teardown();
});

const ctx = () =>
  buildContext({
    principal: { orgId: ORG, userId: USER, role: "owner", demo: false },
    channel: "agent",
    actor: { kind: "agent", threadId: null },
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: "en",
    now: () => new Date("2026-12-10T12:00:00Z"),
    db,
  });

const ITEMS = [
  { name: "Office supplies", quantity: 1, unitPrice: 50, taxRate: 24 },
];

function run(input: Record<string, unknown>) {
  const tool = createTools(ctx(), { role: "owner" }).createDraftExpense;
  return tool.execute!(
    { expenseDate: "2026-12-01", items: ITEMS, ...input } as never,
    { toolCallId: "call-1", messages: [] } as never,
  );
}

const rows = () => db.select().from(documents).where(eq(documents.orgId, ORG));

describe("createDraftExpense books a bill", () => {
  it("books an unpaid bill, approved by the user, when no payment date is given", async () => {
    const result = await run({
      contactName: "Acme",
      supplierInvoiceNumber: "A-7",
      description: "Paper",
      notes: "for the archive",
    });

    const [bill] = await rows();
    expect(bill).toMatchObject({
      kind: "bill",
      status: "booked",
      number: "A-7",
      counterpartyName: "Acme",
      issueDate: "2026-12-01",
      currencyCode: "EUR",
      payableTotal: "62.00",
      vatTotal: "12.00",
      paidTotal: "0.00",
      notes: "Paper",
      internalNotes: "for the archive",
    });
    expect(result).toEqual({
      created: true,
      expenseId: bill.id,
      expenseNumber: "A-7",
      total: "62.00",
    });
    expect(await db.select().from(payments)).toEqual([]);
    expect(await db.select().from(expenses)).toEqual([]);
    const [proposal] = await db.select().from(proposals);
    expect(proposal).toMatchObject({
      capability: "create_bill",
      status: "done",
    });
    const audit = await db.select().from(auditEvents);
    expect(audit).toHaveLength(1);
    // Recorded as the assistant's write, under the approval the person gave.
    expect(audit[0]).toMatchObject({
      actorKind: "agent",
      approvalId: proposal.id,
      userId: USER,
    });
  });

  it("pays the bill on the date the person gave", async () => {
    await run({ contactName: "Acme", paymentDate: "2026-12-03" });

    const [bill] = await rows();
    expect(bill.paidTotal).toBe("62.00");
    const [payment] = await db.select().from(payments);
    expect(payment).toMatchObject({ paidOn: "2026-12-03", amount: "62.00" });
  });

  it("uses the contact of the organisation", async () => {
    const [c] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Linked Supplier" })
      .returning();

    await run({ contactId: c.id });

    const [bill] = await rows();
    expect(bill.contactId).toBe(c.id);
    expect((await purchasesOf(db as never, ORG))[0].total).toBe("62.00");
  });

  it("books nothing for an unpaid bill with no supplier", async () => {
    await expect(run({})).rejects.toThrow("needs a supplier");

    expect(await rows()).toEqual([]);
  });

  it("books nothing when the contact of the card is gone", async () => {
    await expect(
      run({ contactId: "11111111-1111-4111-8111-111111111111" }),
    ).rejects.toThrow(ContactNotFoundError);

    expect(await rows()).toEqual([]);
  });
});

describe("what the assistant reads about purchases", () => {
  const read = async (name: string, input: unknown) => {
    const r = await createExecutor(registry)(name, input, ctx());
    if (!r.ok) throw new Error(r.error.message);
    return r.data as any;
  };

  it("lists bills and supplier credits, a credit with a minus", async () => {
    const bill = await seedBill(db as never, ORG, {
      expenseDate: "2026-12-02",
      supplierInvoiceNumber: "",
      contactName: "Acme",
    });
    const credit = await seedBill(db as never, ORG, {
      expenseDate: "2026-12-01",
      total: "-62.00",
      taxAmount: "-12.00",
      supplierInvoiceNumber: "CR-1",
    });

    const data = await read("list_expense_exceptions", {
      kinds: ["missing_category"],
    });

    expect(data.expenses).toEqual([
      expect.objectContaining({
        id: bill.id,
        number: null,
        supplier: "Acme",
        date: "2026-12-02",
        total: 124,
        totalOriginal: 124,
      }),
      expect.objectContaining({
        id: credit.id,
        number: "CR-1",
        total: -62,
        totalOriginal: -62,
      }),
    ]);
  });

  it("gives the same expense total as the reports", async () => {
    await seedBill(db as never, ORG, { expenseDate: "2026-12-02" });
    await seedBill(db as never, ORG, {
      expenseDate: "2026-12-03",
      total: "-62.00",
      taxAmount: "-12.00",
    });

    const data = await read("get_expense_breakdown", { period: "this_month" });
    const report = await getExpenseTotal(
      ORG,
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-31T00:00:00Z"),
      db,
    );

    expect(data.total).toBe(report.total);
    expect(data.total).toBeGreaterThan(0);
    expect(data.expenseCount).toBe(2);
  });
});
