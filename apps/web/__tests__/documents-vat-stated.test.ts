import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { and, eq } from "drizzle-orm";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

/**
 * An expense whose linked tax office record states VAT 0 (Use myDATA values on
 * a reverse charge, for instance) is not missing VAT, and "no VAT" cannot be
 * confirmed on it. A record that states 24, or none, hides nothing: an edit to
 * 0% after that still shows.
 */
const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

import {
  confirmNoVat,
  countExpenseIssues,
  expenseIssueCondition,
  listExceptions,
} from "@/lib/documents";

describe("a record that states the VAT", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());
  beforeEach(async () => {
    counter += 1;
    orgId = await seedOrg(dbHolder.current, `vat-stated-${counter}`);
  });

  /** A typed 100 with no VAT on a 0% line, linked to a record that books `bookedVat`. */
  async function zeroRateExpense(
    bookedVat: string | null,
    source = "mydata_received",
  ) {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "100.00",
      subtotal: "100.00",
      taxAmount: "0.00",
      taxRate: "0.00",
    });
    await dbHolder.current.insert(inboundDocuments).values({
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source,
      direction: "purchase",
      externalRef: `VS-${counter}`,
      amount: "100.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      matchedExpenseId: expense.id,
      bookedVat,
    });
    return expense;
  }

  const missingVat = async (expenseId: string) =>
    (await listExceptions(orgId)).some(
      (r) => r.kind === "expense_missing_vat" && r.expenseId === expenseId,
    );

  it("stating VAT 0 keeps the expense off the missing-VAT list and cannot be confirmed", async () => {
    const e = await zeroRateExpense("0.00");
    expect(await missingVat(e.id)).toBe(false);
    expect(await confirmNoVat(orgId, e.id)).toEqual({ kind: "unsupported" });
  });

  it.each([["24.00"], [null]])(
    "stating %s hides nothing: still listed, and confirmable",
    async (bookedVat) => {
      const e = await zeroRateExpense(bookedVat);
      expect(await missingVat(e.id)).toBe(true);
      expect(await confirmNoVat(orgId, e.id)).toEqual({ kind: "confirmed" });
    },
  );

  it("a record from another source stating VAT 0 hides nothing: still listed, and confirmable", async () => {
    const e = await zeroRateExpense("0.00", "mailbox");
    expect(await missingVat(e.id)).toBe(true);
    expect(await confirmNoVat(orgId, e.id)).toEqual({ kind: "confirmed" });
  });

  const tabVat = async () =>
    (
      await dbHolder.current
        .select({ id: expenses.id })
        .from(expenses)
        .where(
          and(eq(expenses.orgId, orgId), expenseIssueCondition(orgId, "vat")),
        )
    ).map((r) => r.id);

  it("the Expenses Missing VAT tab and count skip an expense whose record states VAT 0", async () => {
    const e = await zeroRateExpense("0.00");
    expect(await tabVat()).not.toContain(e.id);
    expect((await countExpenseIssues(orgId)).vat).toBe(0);
  });

  it("a record stating 24 with the expense edited to 0% stays in the tab and count", async () => {
    const e = await zeroRateExpense("24.00");
    expect(await tabVat()).toContain(e.id);
    expect((await countExpenseIssues(orgId)).vat).toBe(1);
  });

  it("a mailbox record stating 0 stays in the tab", async () => {
    const e = await zeroRateExpense("0.00", "mailbox");
    expect(await tabVat()).toContain(e.id);
  });

  it.each([
    ["0.00", "mydata_received"],
    ["24.00", "mydata_received"],
    [null, "mydata_received"],
    ["0.00", "mailbox"],
    ["0.00", "mydata_transmitted"],
  ])(
    "to-do list, tab and confirm agree for %s from %s",
    async (bookedVat, source) => {
      const e = await zeroRateExpense(bookedVat, source);
      const todo = await missingVat(e.id);
      expect((await tabVat()).includes(e.id)).toBe(todo);
      expect((await confirmNoVat(orgId, e.id)).kind === "confirmed").toBe(todo);
    },
  );
});
