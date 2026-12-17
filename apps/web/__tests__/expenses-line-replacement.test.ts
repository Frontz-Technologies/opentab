import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenses, expenseItems } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

/**
 * Replacing an expense's lines keeps its money exact: half-cent lines add in
 * whole cents, a credit stays negative when the total is set, and a prepared
 * total that disagrees with the expected one, or an expense of another
 * organisation, is refused without touching the stored expense.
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  prepareLineReplacement,
  writePreparedLineReplacement,
} from "@/lib/expenses";

type Db = Parameters<typeof writePreparedLineReplacement>[0];

const fee = (over: Record<string, string> = {}) => ({
  name: "Fee",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "0",
  taxAmount: "0.00",
  ...over,
});

describe("line replacement on an expense", () => {
  let teardown: () => Promise<void>;
  let orgCounter = 0;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });
  beforeEach(async () => {
    orgCounter += 1;
    orgId = await seedOrg(dbHolder.current, `line-replacement-${orgCounter}`);
  });

  const itemsOf = (expenseId: string) =>
    dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, expenseId));

  async function expenseOf(expenseId: string) {
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, expenseId));
    return row;
  }

  const write = (
    org: string,
    expenseId: string,
    prepared: ReturnType<typeof prepareLineReplacement>,
    expectedTotal: string,
    options?: { credit?: boolean; setTotal?: boolean },
  ) =>
    writePreparedLineReplacement(
      dbHolder.current as unknown as Db,
      org,
      expenseId,
      prepared,
      expectedTotal,
      options,
    );

  it("adds half-cent lines in whole cents", () => {
    const prepared = prepareLineReplacement([
      fee({ quantity: "1.005", unitPrice: "1.00" }),
    ]);
    expect(prepared.subtotal).toBe("1.01");
    expect(prepared.taxAmount).toBe("0.00");
    expect(prepared.total).toBe("1.01");
    expect(prepared.lines[0].netAmount).toBe("1.01");
  });

  it("writes a credit negated, with the total set", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "-124.00",
      subtotal: "-100.00",
      taxAmount: "-24.00",
    });
    const prepared = prepareLineReplacement([
      fee({ taxRate: "24", taxAmount: "24.00" }),
    ]);
    expect(prepared.total).toBe("124.00");

    const written = await write(orgId, expense.id, prepared, "-124.00", {
      credit: true,
      setTotal: true,
    });

    expect(written).toBe(true);
    const after = await expenseOf(expense.id);
    expect([after.total, after.subtotal, after.taxAmount]).toEqual([
      "-124.00",
      "-100.00",
      "-24.00",
    ]);
    const items = await itemsOf(expense.id);
    expect(items).toHaveLength(1);
    expect([
      items[0].unitPrice,
      items[0].taxAmount,
      items[0].lineTotal,
    ]).toEqual(["-100.00", "-24.00", "-124.00"]);
  });

  it("sets a new total when asked", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
    });
    const written = await write(
      orgId,
      expense.id,
      prepareLineReplacement([fee()]),
      "100.00",
      { setTotal: true },
    );
    expect(written).toBe(true);
    expect((await expenseOf(expense.id)).total).toBe("100.00");
  });

  it("refuses when the prepared total differs from the expected one", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
      total: "90.00",
      subtotal: "90.00",
      taxAmount: "0.00",
    });
    const written = await write(
      orgId,
      expense.id,
      prepareLineReplacement([fee()]),
      "99.00",
      { setTotal: true },
    );
    expect(written).toBe(false);
    expect((await expenseOf(expense.id)).total).toBe("90.00");
    const items = await itemsOf(expense.id);
    expect(items.map((i) => i.taxAmount)).toEqual(["24.00"]);
  });

  it("is scoped by organisation: another org's expense is left alone", async () => {
    const otherOrg = await seedOrg(
      dbHolder.current,
      `line-replacement-other-${orgCounter}`,
    );
    const expense = await seedExpense(dbHolder.current, otherOrg);
    const prepared = prepareLineReplacement([
      fee({ taxRate: "24", taxAmount: "24.00" }),
    ]);

    const written = await write(orgId, expense.id, prepared, "124.00", {
      setTotal: true,
    });

    expect(written).toBe(false);
    expect((await expenseOf(expense.id)).total).toBe("124.00");
    const items = await itemsOf(expense.id);
    expect(items.map((i) => i.name)).toEqual(["Item"]);
  });
});
