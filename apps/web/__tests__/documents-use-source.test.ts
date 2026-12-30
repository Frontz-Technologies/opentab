import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  activities,
  documentFlags,
  expenseItems,
  expenses,
  inboundDocuments,
  users,
  DOCUMENT_FLAG_STATUS,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { fillOf, seedExpense, seedOrg } from "./helpers/documents-fixtures";
import { expenseIssueCondition } from "@/lib/documents";

/**
 * "Use myDATA values" swaps the expense's lines for the record's in one
 * transaction, only for what the dialog showed. A stale confirm or any failed
 * step rolls back and leaves the flag open.
 */
const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { badVatAfterWrite: false, failAudit: false },
}));

// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/expenses", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/expenses")>();
  const { expenses: expensesTable } = await import("@opentab/db/schema");
  const { eq: eqOp } = await import("drizzle-orm");
  return {
    ...real,
    writePreparedLineReplacement: async (
      ...args: Parameters<typeof real.writePreparedLineReplacement>
    ) => {
      const written = await real.writePreparedLineReplacement(...args);
      if (written && hooks.badVatAfterWrite) {
        await args[0]
          .update(expensesTable)
          .set({ taxAmount: "99.00" })
          .where(eqOp(expensesTable.id, args[2]));
      }
      return written;
    },
  };
});
vi.mock("@/lib/activities/record", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/activities/record")>();
  return {
    ...real,
    recordActivityInTx: async (
      ...args: Parameters<typeof real.recordActivityInTx>
    ) => {
      if (hooks.failAudit) throw new Error("audit write failed");
      return real.recordActivityInTx(...args);
    },
  };
});

import {
  describeExceptions,
  listExceptions,
  resolveFlag,
} from "@/lib/documents";
import type { SourceChange } from "@/lib/documents";

describe("Use myDATA values: the action", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let counter = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    await ctx.db
      .insert(users)
      .values({ id: "u1", email: "u@example.test", name: "U" });
  });
  afterAll(async () => teardown());
  beforeEach(async () => {
    counter += 1;
    orgId = await seedOrg(db(), `use-source-${counter}`);
    hooks.badVatAfterWrite = false;
    hooks.failAudit = false;
  });

  /** An expense, a tax office record and the open flag between them. */
  async function seed(
    over: {
      expense?: Partial<typeof expenses.$inferInsert> & { taxRate?: string };
      doc?: Partial<typeof inboundDocuments.$inferInsert>;
    } = {},
  ) {
    const expense = await seedExpense(db(), orgId, over.expense);
    const [doc] = await db()
      .insert(inboundDocuments)
      .values({
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        direction: "purchase",
        externalRef: `US-${counter}-${Math.random()}`,
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        ...over.doc,
      })
      .returning();
    const [flag] = await db()
      .insert(documentFlags)
      .values({
        orgId,
        kind: "amount_mismatch",
        expenseId: expense.id,
        inboundDocumentId: doc.id,
        detailJson: { reason: "values_differ" },
      })
      .returning();
    return { expense, doc, flag };
  }

  const confirm = (over: Partial<SourceChange> = {}): SourceChange => ({
    expenseTotal: "124.00",
    expenseVat: "24.00",
    recordTotal: "124.00",
    recordVat: "24.00",
    ...over,
  });

  const use = (
    flagId: string,
    expected: SourceChange | undefined,
    fill = fillOf("124.00", "24.00"),
  ) =>
    resolveFlag(orgId, flagId, "use_source", fill, {
      userId: "u1",
      expected,
    });

  const expenseOf = async (id: string) =>
    (await db().select().from(expenses).where(eq(expenses.id, id)))[0];
  const itemsOf = (id: string) =>
    db().select().from(expenseItems).where(eq(expenseItems.expenseId, id));
  const flagOf = async (id: string) =>
    (
      await db().select().from(documentFlags).where(eq(documentFlags.id, id))
    )[0];
  const docOf = async (id: string) =>
    (
      await db()
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
    )[0];
  const trace = () =>
    db().select().from(activities).where(eq(activities.orgId, orgId));

  /** Nothing of the action stayed: expense, link, flag and audit are as seeded. */
  async function expectUntouched(
    seeded: Awaited<ReturnType<typeof seed>>,
    before: { total: string; taxAmount: string },
  ) {
    const after = await expenseOf(seeded.expense.id);
    expect([after.total, after.taxAmount]).toEqual([
      before.total,
      before.taxAmount,
    ]);
    expect((await itemsOf(seeded.expense.id)).map((i) => i.name)).toEqual([
      "Item",
    ]);
    expect((await docOf(seeded.doc.id)).matchedExpenseId).toBeNull();
    expect((await flagOf(seeded.flag.id)).status).toBe(
      DOCUMENT_FLAG_STATUS.OPEN,
    );
    expect(await trace()).toHaveLength(0);
  }

  it("replaces a typed 13% with the record's 24%, links the record and writes one audit row", async () => {
    const s = await seed({
      expense: { total: "124.00", subtotal: "109.73", taxAmount: "14.27" },
    });

    expect(await use(s.flag.id, confirm({ expenseVat: "14.27" }))).toEqual({
      kind: "resolved",
    });

    const e = await expenseOf(s.expense.id);
    expect([e.total, e.subtotal, e.taxAmount]).toEqual([
      "124.00",
      "100.00",
      "24.00",
    ]);
    expect(await itemsOf(s.expense.id)).toHaveLength(1);
    const doc = await docOf(s.doc.id);
    expect([doc.matchedExpenseId, doc.linkMethod]).toEqual([
      s.expense.id,
      "manual",
    ]);
    expect((await flagOf(s.flag.id)).status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await trace();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityType: "expense",
      entityId: s.expense.id,
      type: "expense.lines_replaced",
      userId: "u1",
    });
    expect(rows[0].payload).toMatchObject({
      inboundDocumentId: s.doc.id,
      oldSubtotal: "109.73",
      oldVat: "14.27",
      oldTotal: "124.00",
      newSubtotal: "100.00",
      newVat: "24.00",
      newTotal: "124.00",
    });
    expect((rows[0].payload as { oldLines: unknown[] }).oldLines).toHaveLength(
      1,
    );
  });

  it("a reverse-charge expense replaced by the record (100, VAT 0) is not in the Missing VAT tab", async () => {
    const s = await seed({
      expense: { total: "124.00", subtotal: "100.00", taxAmount: "24.00" },
      doc: { amount: "100.00", bookedVat: "0.00" },
    });
    expect(
      await use(
        s.flag.id,
        confirm({ recordTotal: "100.00", recordVat: "0.00" }),
        fillOf("100.00", "0.00"),
      ),
    ).toEqual({ kind: "resolved" });
    const e = await expenseOf(s.expense.id);
    expect([e.total, e.taxAmount]).toEqual(["100.00", "0.00"]);
    const tab = await db()
      .select({ id: expenses.id })
      .from(expenses)
      .where(
        and(eq(expenses.orgId, orgId), expenseIssueCondition(orgId, "vat")),
      );
    expect(tab.map((r) => r.id)).not.toContain(s.expense.id);
  });

  it("writes a credit note negative, for a token with negative amounts", async () => {
    const s = await seed({
      expense: { total: "-124.00", subtotal: "-100.00", taxAmount: "-24.00" },
      doc: { kind: "credit_note" },
    });
    const token = confirm({
      expenseTotal: "-124.00",
      expenseVat: "-24.00",
      recordTotal: "-124.00",
      recordVat: "-24.00",
    });
    expect(await use(s.flag.id, token)).toEqual({ kind: "resolved" });
    const e = await expenseOf(s.expense.id);
    expect([e.total, e.subtotal, e.taxAmount]).toEqual([
      "-124.00",
      "-100.00",
      "-24.00",
    ]);
    expect((await itemsOf(s.expense.id))[0].lineTotal).toBe("-124.00");
  });

  it("refuses a confirm that was not shown for the expense as it is now", async () => {
    const edits = [
      ["an amount edit", { total: "130.00" }],
      [
        "a sign flip",
        { total: "-124.00", subtotal: "-100.00", taxAmount: "-24.00" },
      ],
    ] as const;
    for (const [, edit] of edits) {
      const s = await seed();
      await db()
        .update(expenses)
        .set(edit)
        .where(eq(expenses.id, s.expense.id));
      expect(await use(s.flag.id, confirm())).toEqual({ kind: "changed" });
      expect((await flagOf(s.flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
      expect((await itemsOf(s.expense.id)).map((i) => i.name)).toEqual([
        "Item",
      ]);
    }
    expect(await trace()).toHaveLength(0);
  });

  it("refuses a confirm whose record half is not what would be written", async () => {
    const s = await seed();
    expect(await use(s.flag.id, confirm({ recordVat: "13.00" }))).toEqual({
      kind: "changed",
    });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  it("a currency-only edit passes the confirm and is unsupported", async () => {
    const s = await seed();
    await db()
      .update(expenses)
      .set({ currencyCode: "USD" })
      .where(eq(expenses.id, s.expense.id));
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "unsupported" });
    expect((await flagOf(s.flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(await trace()).toHaveLength(0);
  });

  it("a second click finds the flag closed, writes nothing, and leaves one audit row", async () => {
    const s = await seed();
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "resolved" });
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "not_found" });
    expect(await trace()).toHaveLength(1);
  });

  it("rolls back when the record can no longer be linked", async () => {
    const s = await seed({
      doc: { status: INBOUND_DOCUMENT_STATUS.IGNORED },
    });
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "not_found" });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  it("rolls back when the booked VAT does not agree after the write", async () => {
    const s = await seed({ doc: { bookedVat: "24.00" } });
    hooks.badVatAfterWrite = true;
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "unsupported" });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  it("rolls back when the audit row cannot be written", async () => {
    const s = await seed();
    hooks.failAudit = true;
    await expect(use(s.flag.id, confirm())).rejects.toThrow(
      "audit write failed",
    );
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  it("another organisation's flag changes nothing", async () => {
    const s = await seed();
    const other = await seedOrg(db(), `use-source-other-${counter}`);
    expect(
      await resolveFlag(
        other,
        s.flag.id,
        "use_source",
        fillOf("124.00", "24.00"),
        {
          userId: "u1",
          expected: confirm(),
        },
      ),
    ).toEqual({ kind: "not_found" });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  it("needs the shown amounts and a user, and writes nothing without them", async () => {
    const s = await seed();
    const fill = fillOf("124.00", "24.00");
    const run = (context?: { userId?: string; expected?: SourceChange }) =>
      resolveFlag(orgId, s.flag.id, "use_source", fill, context);

    expect(await run()).toEqual({ kind: "invalid" });
    expect(await run({ userId: "u1" })).toEqual({ kind: "invalid" });
    expect(await run({ expected: confirm() })).toEqual({ kind: "invalid" });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  describe("the card and the action agree", () => {
    const cases: [
      string,
      {
        expense?: Partial<typeof expenses.$inferInsert>;
        doc?: Partial<typeof inboundDocuments.$inferInsert>;
        fill?: [string, string];
        shown: boolean;
      },
    ][] = [
      [
        "a VAT-only difference",
        { expense: { taxAmount: "13.00" }, shown: true },
      ],
      [
        "30 VAT against 24",
        { doc: { bookedVat: "30.00" }, fill: ["124.00", "30.00"], shown: true },
      ],
      [
        "a zero-total expense",
        {
          expense: { total: "0.00", subtotal: "0.00", taxAmount: "0.00" },
          shown: true,
        },
      ],
      [
        "a credit note on a zero-total expense",
        {
          expense: { total: "0.00", subtotal: "0.00", taxAmount: "0.00" },
          doc: { kind: "credit_note" },
          shown: true,
        },
      ],
      [
        "a USD record on a USD expense",
        {
          expense: { currencyCode: "USD" },
          doc: { currency: "USD" },
          shown: true,
        },
      ],
      ["a currency mismatch", { doc: { currency: "USD" }, shown: false }],
      [
        "lines that miss the amount",
        { fill: ["119.00", "24.00"], shown: false },
      ],
      [
        "a booked VAT the lines lack",
        { doc: { bookedVat: "20.00" }, shown: false },
      ],
      [
        "a sign flip",
        {
          expense: { total: "-50.00", subtotal: "-40.32", taxAmount: "-9.68" },
          shown: false,
        },
      ],
      [
        "a sale",
        {
          doc: { source: "mydata_transmitted", direction: "sale" },
          shown: false,
        },
      ],
      ["a mail file", { doc: { source: "mailbox" }, shown: false }],
    ];

    it.each(cases)("%s", async (_name, spec) => {
      const s = await seed({ expense: spec.expense, doc: spec.doc });
      const fill = fillOf(...(spec.fill ?? (["124.00", "24.00"] as const)));
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.inboundDocumentId === s.doc.id,
        ),
        fill,
      );
      const result = await resolveFlag(orgId, s.flag.id, "use_source", fill, {
        userId: "u1",
        expected:
          row.sourceChange ??
          confirm({
            expenseTotal: s.expense.total,
            expenseVat: s.expense.taxAmount,
          }),
      });
      expect(Boolean(row.sourceChange)).toBe(spec.shown);
      expect(result.kind).toBe(spec.shown ? "resolved" : "unsupported");
    });

    it("a record linked to another expense", async () => {
      const other = await seedExpense(db(), orgId);
      const s = await seed({ doc: {} });
      await db()
        .update(inboundDocuments)
        .set({ matchedExpenseId: other.id })
        .where(and(eq(inboundDocuments.id, s.doc.id)));
      const fill = fillOf("124.00", "24.00");
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter(
          (r) => r.inboundDocumentId === s.doc.id,
        ),
        fill,
      );
      expect(row.sourceChange).toBeNull();
      expect(await use(s.flag.id, confirm(), fill)).toEqual({
        kind: "unsupported",
      });
    });
  });
});
