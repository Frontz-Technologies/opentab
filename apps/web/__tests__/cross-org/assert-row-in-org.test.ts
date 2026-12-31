import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createTestDb, testOrg } from "@opentab/db/test-utils";
import { organisations, expenseCategories } from "@opentab/db/schema";
import { assertExpenseCategoryInOrg } from "@/lib/security/assert-same-org";

// Freezes the contract of the assert-same-org helpers: they throw
// Error("cross-org-access") when an id is outside the supplied orgId.

describe("assert-same-org helpers", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>["db"];
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;
  let categoryAId: string;
  let categoryBId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    db = ctx.db;
    teardown = ctx.teardown;

    const [a] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "Org A", slug: "org-a-helper-274", countryCode: "GR" }),
      )
      .returning();
    const [b] = await db
      .insert(organisations)
      .values(
        testOrg({ name: "Org B", slug: "org-b-helper-274", countryCode: "GR" }),
      )
      .returning();
    orgAId = a.id;
    orgBId = b.id;

    // Expense categories require a parent expense_group. Seed one.
    const [catA] = await db
      .insert(expenseCategories)
      .values({
        orgId: orgAId,
        groupCode: "other",
        code: "A-1",
        name: "Cat A",
      })
      .returning();
    const [catB] = await db
      .insert(expenseCategories)
      .values({
        orgId: orgBId,
        groupCode: "other",
        code: "B-1",
        name: "Cat B",
      })
      .returning();
    categoryAId = catA.id;
    categoryBId = catB.id;
  });

  afterAll(async () => {
    await teardown();
  });

  describe("assertExpenseCategoryInOrg", () => {
    it("resolves when the category belongs to the org", async () => {
      await expect(
        assertExpenseCategoryInOrg(db, categoryAId, orgAId),
      ).resolves.toBeUndefined();
    });

    it("throws cross-org-access when the category belongs to another org", async () => {
      await expect(
        assertExpenseCategoryInOrg(db, categoryBId, orgAId),
      ).rejects.toThrow("cross-org-access");
    });
  });
});
