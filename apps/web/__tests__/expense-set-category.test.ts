import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenseCategories, expenseGroups, expenses } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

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
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { setExpenseCategory } from "@/app/(app)/expenses/edit-actions";

describe("setExpenseCategory", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let categoryId: string;
  let otherCategoryId: string;

  const session = (role = "owner", org = orgId) => ({
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: org, defaultCurrency: "EUR", countryCode: "GR" },
  });
  const categoryOf = async (id: string) =>
    (
      await dbHolder.current.select().from(expenses).where(eq(expenses.id, id))
    )[0].categoryId;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "set-cat");
    otherOrgId = await seedOrg(ctx.db, "set-cat-other");
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [c1] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "S-1", name: "One" })
      .returning();
    const [c2] = await ctx.db
      .insert(expenseCategories)
      .values({
        orgId: otherOrgId,
        groupCode: "other",
        code: "S-2",
        name: "Two",
      })
      .returning();
    categoryId = c1.id;
    otherCategoryId = c2.id;
  });
  afterAll(async () => teardown());
  beforeEach(() => getSessionMock.mockResolvedValue(session()));

  it("sets the category and nothing else", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    expect(await setExpenseCategory(e.id, categoryId)).toEqual({
      success: true,
    });
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, e.id));
    expect(row.categoryId).toBe(categoryId);
    expect(row.total).toBe("124.00");
    expect(row.expenseNumber).toBe(e.expenseNumber);
  });

  it("refuses another org's expense or category, unknown and bad ids", async () => {
    const mine = await seedExpense(dbHolder.current, orgId);
    const theirs = await seedExpense(dbHolder.current, otherOrgId);
    const notFound = { success: false, error: "notFound" };
    expect(await setExpenseCategory(theirs.id, categoryId)).toEqual(notFound);
    expect(await setExpenseCategory(mine.id, otherCategoryId)).toEqual(
      notFound,
    );
    expect(
      await setExpenseCategory(
        "00000000-0000-4000-8000-000000000000",
        categoryId,
      ),
    ).toEqual(notFound);
    expect(await setExpenseCategory("nope", categoryId)).toEqual(notFound);
    expect(await categoryOf(mine.id)).toBeNull();
    expect(await categoryOf(theirs.id)).toBeNull();
  });

  it("refuses an accountant", async () => {
    getSessionMock.mockResolvedValue(session("accountant"));
    const e = await seedExpense(dbHolder.current, orgId);
    expect(await setExpenseCategory(e.id, categoryId)).toEqual({
      success: false,
      error: "forbidden",
    });
    expect(await categoryOf(e.id)).toBeNull();
  });
});
