import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseGroups, type ExpenseGroup } from "@opentab/db/schema";
import { GROUP_TYPE_MARKER } from "../lib/expenses/group-type";

// The groups are system rows written by the baseline migration, so the test
// reads them from a database built the way a deploy builds it.
describe("expense-group type mapping", () => {
  let groups: ExpenseGroup[];
  let teardown: () => Promise<void>;
  const find = (code: string) => groups.find((g) => g.code === code);

  beforeAll(async () => {
    const ctx = await createTestDb();
    teardown = ctx.teardown;
    groups = await ctx.db.select().from(expenseGroups);
  });
  afterAll(async () => {
    await teardown();
  });

  it("the migration seeds the 20 groups", () => {
    expect(groups).toHaveLength(20);
  });

  it("known operating-expense groups are tagged operating_expense", () => {
    const expected = [
      "rent",
      "utilities",
      "telecom",
      "office_supplies",
      "software",
      "hardware",
      "professional_services",
      "marketing",
      "travel",
      "transport",
      "insurance",
      "meals_entertainment",
      "bank_fees",
      "training",
      "salaries",
      "employee_benefits",
      "repairs_maintenance",
    ];
    for (const code of expected) {
      expect(find(code), `missing group ${code}`).toBeDefined();
      expect(find(code)?.type, `${code} should be operating_expense`).toBe(
        "operating_expense",
      );
    }
  });

  it("the purchases group is tagged as purchase (COGS)", () => {
    expect(find("purchases")?.type).toBe("purchase");
  });

  it("taxes_contributions and other are tagged as other (below-operating)", () => {
    expect(find("taxes_contributions")?.type).toBe("other");
    expect(find("other")?.type).toBe("other");
  });

  it("marker map covers all 4 type values", () => {
    const types: Array<keyof typeof GROUP_TYPE_MARKER> = [
      "operating_expense",
      "purchase",
      "asset",
      "other",
    ];
    for (const t of types) {
      expect(GROUP_TYPE_MARKER[t]).toBeTruthy();
    }
  });
});
