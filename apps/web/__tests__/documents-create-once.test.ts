import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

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
// PGlite has one connection, so the real advisory lock is not available.
// This stand-in keeps its promise: one turn per organisation at a time.
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const tails = new Map<string, Promise<unknown>>();
  return {
    ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>): Promise<T> => {
      const run = (tails.get(orgId) ?? Promise.resolve()).then(fn, fn);
      tails.set(
        orgId,
        run.catch(() => undefined),
      );
      return run;
    },
  };
});

import { createExpenseFromSourceRecord } from "@/lib/documents";
import { normalizeDocumentNumber } from "@/lib/documents/normalize-number";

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
    overrides: Partial<typeof inboundDocuments.$inferInsert> = {},
    forOrg = orgId,
  ) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        direction: "purchase",
        orgId: forOrg,
        countryCode: "GR",
        kind: "invoice",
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

  const expensesOf = (forOrg: string) =>
    dbHolder.current.select().from(expenses).where(eq(expenses.orgId, forOrg));
  const rowOf = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];

  it("links to the expense the same invoice already made, from another source", async () => {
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
    expect(await expensesOf(org)).toHaveLength(1);
    const row = await rowOf(second.id);
    expect(row.status).toBe(INBOUND_DOCUMENT_STATUS.MATCHED);
    expect(row.matchedExpenseId).toBe(a.kind === "created" ? a.expenseId : "");
    expect(row.linkMethod).toBe("vat_number_amount");
  });

  it("links to an expense the user typed in", async () => {
    const org = await seedOrg(dbHolder.current, "once-typed");
    const typed = await seedExpense(dbHolder.current, org);
    const doc = await seedDoc({}, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result).toEqual({ kind: "exists", expenseId: typed.id });
    expect(await expensesOf(org)).toHaveLength(1);
  });

  it("two calls at once for the same invoice give one expense", async () => {
    const org = await seedOrg(dbHolder.current, "once-parallel");
    const first = await seedDoc({ source: "mydata_received" }, org);
    const second = await seedDoc({ source: "mailbox" }, org);

    const [a, b] = await Promise.all([
      createExpenseFromSourceRecord(org, first.id),
      createExpenseFromSourceRecord(org, second.id),
    ]);

    // One makes the expense, the other finds it.
    expect([a.kind, b.kind].sort()).toEqual(["created", "exists"]);
    expect(await expensesOf(org)).toHaveLength(1);
    if ("expenseId" in a && "expenseId" in b) {
      expect(a.expenseId).toBe(b.expenseId);
    }
  });

  it("never matches another organisation's expense", async () => {
    const org = await seedOrg(dbHolder.current, "once-isolated");
    const theirs = await seedExpense(dbHolder.current, otherOrgId);
    const doc = await seedDoc({}, org);

    const result = await createExpenseFromSourceRecord(org, doc.id);

    expect(result.kind).toBe("created");
    if (result.kind === "created") {
      expect(result.expenseId).not.toBe(theirs.id);
    }
    expect(await expensesOf(org)).toHaveLength(1);
    expect(await expensesOf(otherOrgId)).toHaveLength(1);
  });
});
