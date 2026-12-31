import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { inboxItems, INBOX_ITEM_STATUS } from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
// One turn per organisation at a time; a nested call of the holder runs at once.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));

import { normalizeDocumentNumber } from "@/lib/books";
import { createExpenseFromSourceRecord } from "./helpers/inbox-writers";

describe("create expense from a document: one expense per invoice", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let counter = 0;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "once-a");
    otherOrgId = await seedOrg(ctx.db, "once-b");
  });
  afterAll(async () => teardown());

  async function seedDoc(
    overrides: Partial<typeof inboxItems.$inferInsert> = {},
    forOrg = orgId,
  ) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboxItems)
      .values({
        direction: "purchase",
        orgId: forOrg,
        kind: "bill",
        source: "mydata_received",
        externalRef: `ONCE-${counter}`,
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: normalizeDocumentNumber("TPY 0012"),
        ...overrides,
      })
      .returning();
    return row;
  }

  const billsOf = (forOrg: string) => purchasesOf(dbHolder.current, forOrg);
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, id))
    )[0];

  it("links to the bill the same invoice already made, from another source", async () => {
    const org = await seedOrg(dbHolder.current, "once-two-ways");
    const first = await seedDoc({ source: "mydata_received" }, org);
    const second = await seedDoc({ source: "mailbox" }, org);

    const a = await createExpenseFromSourceRecord(org, first.id);
    const b = await createExpenseFromSourceRecord(org, second.id);

    expect(a.kind).toBe("created");
    expect(b).toEqual({
      kind: "exists",
      expenseId: a.kind === "created" ? a.expenseId : "",
    });
    expect(await billsOf(org)).toHaveLength(1);
    const row = await rowOf(second.id);
    expect(row.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(row.documentId).toBe(a.kind === "created" ? a.expenseId : "");
    expect(row.linkMethod).toBe("vat_number_amount");
  });

  it("links to a bill the user typed in", async () => {
    const org = await seedOrg(dbHolder.current, "once-typed");
    const typed = await seedBill(dbHolder.current, org);
    const doc = await seedDoc({}, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result).toEqual({ kind: "exists", expenseId: typed.id });
    expect(await billsOf(org)).toHaveLength(1);
  });

  it("two calls at once for the same invoice give one bill", async () => {
    const org = await seedOrg(dbHolder.current, "once-parallel");
    const first = await seedDoc({ source: "mydata_received" }, org);
    const second = await seedDoc({ source: "mailbox" }, org);

    const [a, b] = await Promise.all([
      createExpenseFromSourceRecord(org, first.id),
      createExpenseFromSourceRecord(org, second.id),
    ]);

    // One makes the bill, the other finds it.
    expect([a.kind, b.kind].sort()).toEqual(["created", "exists"]);
    expect(await billsOf(org)).toHaveLength(1);
    if ("expenseId" in a && "expenseId" in b) {
      expect(a.expenseId).toBe(b.expenseId);
    }
  });

  it("never matches another organisation's bill", async () => {
    const org = await seedOrg(dbHolder.current, "once-isolated");
    const theirs = await seedBill(dbHolder.current, otherOrgId);
    const doc = await seedDoc({}, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result.kind).toBe("created");
    if (result.kind === "created") {
      expect(result.expenseId).not.toBe(theirs.id);
    }
    expect(await billsOf(org)).toHaveLength(1);
    expect(await billsOf(otherOrgId)).toHaveLength(1);
  });
});
