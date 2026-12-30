import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, type TestDatabase } from "../test-utils";
import {
  expenses,
  expenseItems,
  organisations,
  users,
  expenseCategories,
  expenseGroups,
} from "../schema/index";
import { sql } from "drizzle-orm";

/**
 * These tests verify the SQL aggregation patterns used by
 * apps/web/lib/reports/queries.ts, using PGlite directly.
 */
describe("report aggregation queries", () => {
  let db: TestDatabase;
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  beforeAll(async () => {
    const result = await createTestDb();
    db = result.db;
    teardown = result.teardown;

    await db.insert(users).values({
      id: "user-1",
      email: "test@example.com",
      name: "Test User",
    });

    const [org] = await db
      .insert(organisations)
      .values({ name: "Test Org", slug: "test-org", countryCode: "GR" })
      .returning();
    orgId = org.id;

    // Use already-seeded expense group from test-utils
    const [cat] = await db
      .insert(expenseCategories)
      .values({
        orgId,
        groupCode: "software",
        code: "saas",
        name: "SaaS Subscriptions",
      })
      .returning();
    categoryId = cat.id;
  });

  afterAll(async () => {
    await teardown();
  });

  async function createExpense(
    overrides: {
      expenseDate?: string;
      total?: string;
    } = {},
  ) {
    const num = `EXP-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const [exp] = await db
      .insert(expenses)
      .values({
        orgId,
        expenseNumber: num,
        expenseDate: overrides.expenseDate ?? "2026-04-01",
        total: overrides.total ?? "500.00",
        categoryId,
      })
      .returning();
    return exp;
  }

  describe("expense queries", () => {
    it("sums expenses within date range", async () => {
      await createExpense({
        total: "200.00",
        expenseDate: "2026-08-10",
      });
      await createExpense({
        total: "300.00",
        expenseDate: "2026-08-15",
      });

      const result = await db.execute(sql`
        SELECT COALESCE(SUM(total::numeric), 0) AS total, COUNT(*)::int AS count
        FROM expense
        WHERE org_id = ${orgId}
          AND expense_date BETWEEN '2026-08-01' AND '2026-08-31'
      `);
      const rows = (result as any).rows as Record<string, unknown>[];
      expect(Number(rows[0].total)).toBe(500);
      expect(Number(rows[0].count)).toBe(2);
    });

    it("groups expenses by category with correct totals", async () => {
      await createExpense({
        total: "300.00",
        expenseDate: "2026-09-01",
      });
      await createExpense({
        total: "150.00",
        expenseDate: "2026-09-15",
      });

      const result = await db.execute(sql`
        SELECT e.category_id, COALESCE(ec.name, 'Uncategorized') AS category,
          COALESCE(SUM(e.total::numeric), 0) AS total
        FROM expense e
        LEFT JOIN expense_category ec ON ec.id = e.category_id
        WHERE e.org_id = ${orgId}
          AND e.expense_date BETWEEN '2026-09-01' AND '2026-09-30'
        GROUP BY e.category_id, ec.name
        ORDER BY SUM(e.total::numeric) DESC
      `);
      const rows = (result as any).rows as Record<string, unknown>[];
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(Number(rows[0].total)).toBe(450);
    });
  });
});
