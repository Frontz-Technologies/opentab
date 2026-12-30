import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { organisations, invoiceSequences } from "@opentab/db/schema";

// An expense takes its number in the same transaction as its rows, so a failed
// or repeated insert leaves the sequence where it was.

const FAIL_NAME = "FAIL-INSERT";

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

import { createDraftExpense } from "./helpers/draft-expense";
import {
  insertDraftExpense,
  prepareDraftExpense,
  type CreateDraftExpenseInput,
} from "@/lib/expenses/draft-expenses";

describe("draft expense numbering", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await ctx.db.execute(
      sql.raw(`
        CREATE FUNCTION fail_expense_item() RETURNS trigger AS $$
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
        CREATE TRIGGER fail_expense_item_trg BEFORE INSERT ON expense_item
        FOR EACH ROW EXECUTE FUNCTION fail_expense_item()
      `),
    );
    // Stands in for a rival insert of the same idempotency key, landing after
    // the loser's pre-check and before its row. Checks the rival's own number so the
    // trigger does not recurse.
    await ctx.db.execute(
      sql.raw(`
        CREATE FUNCTION rival_expense() RETURNS trigger AS $$
        BEGIN
          IF NEW.import_idempotency_key = 'key-numbering-race'
             AND NEW.expense_number <> 'EXP-RIVAL' THEN
            INSERT INTO expense (org_id, contact_id, expense_number, expense_date, import_idempotency_key)
            VALUES (NEW.org_id, NEW.contact_id, 'EXP-RIVAL', NEW.expense_date, NEW.import_idempotency_key)
            ON CONFLICT DO NOTHING;
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql
      `),
    );
    await ctx.db.execute(
      sql.raw(`
        CREATE TRIGGER rival_expense_trg BEFORE INSERT ON expense
        FOR EACH ROW EXECUTE FUNCTION rival_expense()
      `),
    );
    const [org] = await ctx.db
      .insert(organisations)
      .values({ name: "Org", slug: "org-draft-numbering", countryCode: "GR" })
      .returning();
    orgId = org.id;
  });
  afterAll(async () => teardown());

  const input = (name: string) =>
    ({
      contactId: "",
      categoryId: "",
      expenseDate: "2026-04-03",
      currencyCode: "EUR",
      usesInclusiveTax: false,
      items: [
        {
          sortOrder: 0,
          name,
          description: "",
          quantity: "1",
          unitPrice: "10.00",
          taxRate: "0.00",
        },
      ],
    }) as CreateDraftExpenseInput;

  const digits = (n: string) => Number(n.replace(/\D/g, ""));

  async function nextNumber() {
    const [seq] = await dbHolder.current
      .select()
      .from(invoiceSequences)
      .where(
        and(
          eq(invoiceSequences.orgId, orgId),
          eq(invoiceSequences.type, "expense"),
        ),
      );
    return seq?.nextNumber ?? 1;
  }

  it("a failed insert takes no number", async () => {
    const first = (
      await createDraftExpense(dbHolder.current, orgId, input("One"))
    ).expense;
    const before = await nextNumber();

    await expect(
      createDraftExpense(dbHolder.current, orgId, input(FAIL_NAME)),
    ).rejects.toThrow();
    expect(await nextNumber()).toBe(before);

    const third = (
      await createDraftExpense(dbHolder.current, orgId, input("Three"))
    ).expense;
    expect(digits(third.expenseNumber)).toBe(digits(first.expenseNumber) + 1);
  });

  it("an idempotent repeat takes no number", async () => {
    const options = { importIdempotencyKey: "key-numbering-1" };
    const insert = async () => {
      const prepared = await prepareDraftExpense(
        dbHolder.current,
        orgId,
        input("Keyed"),
      );
      return dbHolder.current.transaction((tx) =>
        insertDraftExpense(tx, orgId, prepared, options),
      );
    };

    const first = await insert();
    const before = await nextNumber();
    const second = await insert();

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.expense.id).toBe(first.expense.id);
    expect(await nextNumber()).toBe(before);
  });

  it("a concurrent insert of the same key takes no number", async () => {
    // The rival trigger inserts its row after the loser's idempotency check
    // and before its own insert lands, so the loser never gets a number.
    const options = { importIdempotencyKey: "key-numbering-race" };
    const prepared = await prepareDraftExpense(
      dbHolder.current,
      orgId,
      input("Race"),
    );
    const before = await nextNumber();

    const result = await dbHolder.current.transaction((tx) =>
      insertDraftExpense(tx, orgId, prepared, options),
    );

    expect(result.created).toBe(false);
    expect(result.expense.expenseNumber).toBe("EXP-RIVAL");
    expect(await nextNumber()).toBe(before);
  });

  it("the same key twice in one transaction takes one number and one expense", async () => {
    const options = { importIdempotencyKey: "key-numbering-2" };
    const prepared = await prepareDraftExpense(
      dbHolder.current,
      orgId,
      input("Twice"),
    );
    const before = await nextNumber();

    const [first, second] = await dbHolder.current.transaction(async (tx) => [
      await insertDraftExpense(tx, orgId, prepared, options),
      await insertDraftExpense(tx, orgId, prepared, options),
    ]);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.expense.id).toBe(first.expense.id);
    expect(first.expense.expenseNumber).not.toMatch(/^pending-/);
    expect(await nextNumber()).toBe(before + 1);
  });
});
