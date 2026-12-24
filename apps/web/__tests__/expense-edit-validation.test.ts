import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import {
  hasFieldErrors,
  validateExpenseEdit,
} from "@/app/(app)/expenses/[id]/edit/validate-expense-edit";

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

import { hasOpenAmountMismatch } from "@/lib/documents";

describe("validateExpenseEdit", () => {
  it("names a blank date, and accepts a filled one", () => {
    const blank = validateExpenseEdit({ expenseDate: " " });
    expect(blank.expenseDate).toBe(true);
    expect(hasFieldErrors(blank)).toBe(true);
    expect(
      hasFieldErrors(validateExpenseEdit({ expenseDate: "2026-03-10" })),
    ).toBe(false);
  });
});

describe("hasOpenAmountMismatch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "mm-a");
    otherOrgId = await seedOrg(ctx.db, "mm-b");
  });
  afterAll(async () => teardown());

  const flag = (
    expenseId: string,
    over: { orgId?: string; kind?: string; status?: string } = {},
  ) =>
    dbHolder.current.insert(documentFlags).values({
      orgId: over.orgId ?? orgId,
      kind: over.kind ?? DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: over.status ?? DOCUMENT_FLAG_STATUS.OPEN,
      expenseId,
    });

  it("is true only for an open amount flag of this org and expense", async () => {
    const open = await seedExpense(dbHolder.current, orgId);
    const closed = await seedExpense(dbHolder.current, orgId);
    const otherKind = await seedExpense(dbHolder.current, orgId);
    const none = await seedExpense(dbHolder.current, orgId);
    await flag(open.id);
    await flag(closed.id, { status: DOCUMENT_FLAG_STATUS.RESOLVED });
    await flag(otherKind.id, { kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE });

    expect(await hasOpenAmountMismatch(orgId, open.id)).toBe(true);
    expect(await hasOpenAmountMismatch(orgId, closed.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, otherKind.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, none.id)).toBe(false);
    expect(await hasOpenAmountMismatch(otherOrgId, open.id)).toBe(false);
    expect(await hasOpenAmountMismatch(orgId, "not-a-uuid")).toBe(false);
  });
});
