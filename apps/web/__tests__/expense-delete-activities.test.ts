import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { activities, expenses } from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

/**
 * Deleting an expense deletes the `expense.lines_replaced` rows written for
 * it (they hold the old lines, and no foreign key follows the expense), and
 * only those of that expense in that organisation.
 */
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
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { deleteExpense } from "@/app/(app)/expenses/actions";

describe("deleteExpense and the audit rows of replaced lines", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "del-act-a");
    otherOrgId = await seedOrg(ctx.db, "del-act-b");
  });
  afterAll(async () => teardown());

  const trace = (org: string, entityId: string) =>
    dbHolder.current.insert(activities).values({
      orgId: org,
      entityType: "expense",
      entityId,
      userId: null,
      type: "expense.lines_replaced",
      payload: {},
    });

  it("removes that expense's rows and no other expense's or organisation's", async () => {
    getSessionMock.mockResolvedValue({
      user: { id: "u1", email: "u@e", name: "U", locale: "en" },
      role: "owner",
      org: { id: orgId, defaultCurrency: "EUR", countryCode: "GR" },
    });
    const gone = await seedExpense(dbHolder.current, orgId);
    const kept = await seedExpense(dbHolder.current, orgId);
    const theirs = await seedExpense(dbHolder.current, otherOrgId);
    await trace(orgId, gone.id);
    await trace(orgId, kept.id);
    await trace(otherOrgId, theirs.id);

    expect(await deleteExpense(gone.id)).toMatchObject({ success: true });

    expect(
      await dbHolder.current
        .select()
        .from(expenses)
        .where(eq(expenses.id, gone.id)),
    ).toHaveLength(0);
    const rows = await dbHolder.current.select().from(activities);
    expect(rows.map((r) => r.entityId).sort()).toEqual(
      [kept.id, theirs.id].sort(),
    );
  });

  it("cannot reach another organisation's expense or rows", async () => {
    const theirs = await seedExpense(dbHolder.current, otherOrgId);
    await trace(otherOrgId, theirs.id);

    expect(await deleteExpense(theirs.id)).toMatchObject({ success: false });

    const rows = await dbHolder.current
      .select()
      .from(activities)
      .where(eq(activities.entityId, theirs.id));
    expect(rows).toHaveLength(1);
  });
});
