import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  recurringExpenses,
  recurringExpenseItems,
} from "@opentab/db/schema";

// updateRecurringExpense and createRecurringExpense write a header plus
// N item rows. They must do it in one transaction, so a failing item
// insert leaves the database exactly as it was. The failure is injected
// with a trigger that rejects any item named FAIL_NAME, so the second
// insert throws regardless of how the action issues its queries.

const FAIL_NAME = "FAIL-INSERT";

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: getSessionMock,
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  createRecurringExpense,
  updateRecurringExpense,
} from "@/app/(app)/recurring-expenses/actions";

describe("recurring expense actions: atomic writes", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;

    await ctx.db.execute(
      sql.raw(`
        CREATE FUNCTION fail_recurring_expense_item() RETURNS trigger AS $$
        BEGIN
          IF NEW.name = '${FAIL_NAME}' THEN
            RAISE EXCEPTION 'injected item insert failure';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
      `),
    );
    await ctx.db.execute(
      sql.raw(`
        CREATE TRIGGER fail_recurring_expense_item_trg
        BEFORE INSERT ON recurring_expense_item
        FOR EACH ROW EXECUTE FUNCTION fail_recurring_expense_item()
      `),
    );

    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-re-348", countryCode: "GR" })
      .returning();
    orgId = org.id;
  });

  afterAll(async () => {
    await teardown();
  });

  function ownerSession() {
    return {
      user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: orgId,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
        fiscalYearStart: 1,
        taxId: null,
        taxAuthority: null,
        addressLine1: null,
        addressLine2: null,
        city: null,
        postalCode: null,
        region: null,
        phone: null,
        setupCompletedSteps: [],
        isDemo: false,
      },
    };
  }

  function item(name: string, sortOrder: number) {
    return {
      sortOrder,
      name,
      quantity: "1",
      unitPrice: "10.00",
      taxRate: "0.00",
    };
  }

  // `description` doubles as the marker that tells rows of one test apart.
  function expenseForm(items: ReturnType<typeof item>[], description: string) {
    const fd = new FormData();
    fd.set("frequency", "4");
    fd.set("startDate", "2026-04-01");
    fd.set("nextRunDate", "2026-05-01");
    fd.set("currencyCode", "EUR");
    fd.set("description", description);
    fd.set("items", JSON.stringify(items));
    return fd;
  }

  async function seedRecurringExpense() {
    getSessionMock.mockResolvedValue(ownerSession());
    const [rec] = await dbHolder.current
      .insert(recurringExpenses)
      .values({
        orgId,
        startDate: "2026-04-01",
        nextRunDate: "2026-05-01",
        description: "original description",
      })
      .returning();
    await dbHolder.current.insert(recurringExpenseItems).values([
      {
        recurringExpenseId: rec.id,
        sortOrder: 0,
        name: "Original A",
        quantity: "1",
        unitPrice: "10.00",
        lineTotal: "10.00",
      },
      {
        recurringExpenseId: rec.id,
        sortOrder: 1,
        name: "Original B",
        quantity: "1",
        unitPrice: "20.00",
        lineTotal: "20.00",
      },
    ]);
    return rec;
  }

  async function itemNames(recurringId: string) {
    const rows = await dbHolder.current
      .select()
      .from(recurringExpenseItems)
      .where(eq(recurringExpenseItems.recurringExpenseId, recurringId));
    return rows.sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.name);
  }

  it("updateRecurringExpense replaces header and items on success", async () => {
    const rec = await seedRecurringExpense();

    const result = await updateRecurringExpense(
      rec.id,
      expenseForm([item("New 1", 0), item("New 2", 1)], "new description"),
    );
    expect(result.success).toBe(true);

    const [row] = await dbHolder.current
      .select()
      .from(recurringExpenses)
      .where(eq(recurringExpenses.id, rec.id));
    expect(row.description).toBe("new description");
    expect(await itemNames(rec.id)).toEqual(["New 1", "New 2"]);
  });

  it("updateRecurringExpense leaves header and items untouched when the second item insert fails", async () => {
    const rec = await seedRecurringExpense();

    await expect(
      updateRecurringExpense(
        rec.id,
        expenseForm([item("New 1", 0), item(FAIL_NAME, 1)], "new description"),
      ),
    ).rejects.toThrow();

    const [row] = await dbHolder.current
      .select()
      .from(recurringExpenses)
      .where(eq(recurringExpenses.id, rec.id));
    expect(row.description).toBe("original description");
    expect(await itemNames(rec.id)).toEqual(["Original A", "Original B"]);
  });

  it("createRecurringExpense stores header and items on success", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    const result = await createRecurringExpense(
      expenseForm([item("One", 0), item("Two", 1)], "create ok"),
    );
    expect(result.success).toBe(true);
    if (!result.success || !result.recurring) {
      throw new Error("create failed");
    }
    expect(await itemNames(result.recurring.id)).toEqual(["One", "Two"]);
  });

  it("createRecurringExpense leaves no header row when the second item insert fails", async () => {
    getSessionMock.mockResolvedValue(ownerSession());

    await expect(
      createRecurringExpense(
        expenseForm([item("One", 0), item(FAIL_NAME, 1)], "create failing"),
      ),
    ).rejects.toThrow();

    const rows = await dbHolder.current
      .select()
      .from(recurringExpenses)
      .where(eq(recurringExpenses.description, "create failing"));
    expect(rows).toHaveLength(0);
  });
});
