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
  documents,
  inboxItems,
  users,
  DOCUMENT_FLAG_STATUS,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import { fillOf, seedOrg } from "./helpers/documents-fixtures";
import {
  purchaseLines,
  purchasesOf,
  seedBill,
  vatEntered,
  type TypedPurchase,
} from "./helpers/purchase-view";

/**
 * "Use myDATA values" swaps the bill's lines for the record's in one
 * transaction, only for what the dialog showed. A stale confirm or any failed
 * step rolls back and leaves the flag open.
 */
const { dbHolder, hooks } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  hooks: { failAudit: false },
}));

// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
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
  countExpenseIssues,
  describeExceptions,
  listExceptions,
} from "./helpers/inbox-readers";
import type { SourceChange } from "@/lib/inbox";
import { resolveFlag } from "./helpers/inbox-writers";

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
    hooks.failAudit = false;
  });

  /** A bill, a tax office record and the open flag between them. */
  async function seed(
    over: {
      bill?: TypedPurchase;
      doc?: Partial<typeof inboxItems.$inferInsert>;
    } = {},
  ) {
    const bill = await seedBill(db(), orgId, over.bill);
    const [doc] = await db()
      .insert(inboxItems)
      .values({
        orgId,
        kind: over.doc?.direction === "sale" ? "invoice" : "bill",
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
        documentId: bill.id,
        inboxItemId: doc.id,
        detailJson: { reason: "values_differ" },
      })
      .returning();
    return { bill, doc, flag };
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

  const billOf = async (id: string) =>
    (await purchasesOf(db(), orgId)).find((b) => b.id === id)!;
  const linesOf = (id: string) => purchaseLines(db(), id);
  const flagOf = async (id: string) =>
    (
      await db().select().from(documentFlags).where(eq(documentFlags.id, id))
    )[0];
  const docOf = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];
  const trace = () =>
    db().select().from(activities).where(eq(activities.orgId, orgId));

  /** Nothing of the action stayed: bill, link, flag and audit are as seeded. */
  async function expectUntouched(
    seeded: Awaited<ReturnType<typeof seed>>,
    before: { total: string; taxAmount: string },
  ) {
    const after = await billOf(seeded.bill.id);
    expect([after.total, after.taxAmount]).toEqual([
      before.total,
      before.taxAmount,
    ]);
    expect((await linesOf(seeded.bill.id)).map((l) => l.name)).toEqual([
      "Item",
    ]);
    expect((await docOf(seeded.doc.id)).documentId).toBeNull();
    expect((await flagOf(seeded.flag.id)).status).toBe(
      DOCUMENT_FLAG_STATUS.OPEN,
    );
    expect(await trace()).toHaveLength(0);
  }

  it("replaces a typed 13% with the record's 24%, links the record and writes one audit row", async () => {
    const s = await seed({
      bill: {
        total: "124.00",
        subtotal: "109.73",
        taxAmount: "14.27",
        taxRate: "13.00",
      },
    });

    expect(await use(s.flag.id, confirm({ expenseVat: "14.27" }))).toEqual({
      kind: "resolved",
    });

    const bill = await billOf(s.bill.id);
    expect([bill.total, bill.subtotal, bill.taxAmount]).toEqual([
      "124.00",
      "100.00",
      "24.00",
    ]);
    expect(await linesOf(s.bill.id)).toHaveLength(1);
    const doc = await docOf(s.doc.id);
    expect([doc.documentId, doc.linkMethod]).toEqual([s.bill.id, "manual"]);
    expect((await flagOf(s.flag.id)).status).toBe(
      DOCUMENT_FLAG_STATUS.RESOLVED,
    );
    const rows = await trace();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entityType: "document",
      entityId: s.bill.id,
      type: "document.updated",
      userId: "u1",
    });
    expect(rows[0].payload).toMatchObject({
      action: "use_source",
      inboxItemId: s.doc.id,
      oldVat: "14.27",
      oldTotal: "124.00",
      newVat: "24.00",
      newTotal: "124.00",
    });
  });

  it("a reverse-charge bill replaced by the record (100, VAT 0) is not in the Missing VAT tab", async () => {
    const s = await seed({
      doc: { amount: "100.00", bookedVat: "0.00" },
    });
    expect(
      await use(
        s.flag.id,
        confirm({ recordTotal: "100.00", recordVat: "0.00" }),
        fillOf("100.00", "0.00"),
      ),
    ).toEqual({ kind: "resolved" });
    const bill = await billOf(s.bill.id);
    expect([bill.total, bill.taxAmount]).toEqual(["100.00", "0.00"]);
    expect((await countExpenseIssues(orgId)).vat).toBe(0);
  });

  it("writes a supplier credit negative, for a token with negative amounts", async () => {
    const s = await seed({
      bill: { total: "-124.00", taxAmount: "24.00" },
      doc: { kind: "supplier_credit" },
    });
    const token = confirm({
      expenseTotal: "-124.00",
      expenseVat: "-24.00",
      recordTotal: "-124.00",
      recordVat: "-24.00",
    });
    expect(await use(s.flag.id, token)).toEqual({ kind: "resolved" });
    const bill = await billOf(s.bill.id);
    expect([bill.total, bill.subtotal, bill.taxAmount]).toEqual([
      "-124.00",
      "-100.00",
      "-24.00",
    ]);
  });

  it("refuses a confirm that was not shown for the bill as it is now", async () => {
    const s = await seed();
    await vatEntered(db(), orgId, s.bill.id, {
      rate: "30.00",
      vat: "30.00",
      net: "100.00",
    });
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "changed" });
    expect((await flagOf(s.flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect((await billOf(s.bill.id)).total).toBe("130.00");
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
      .update(documents)
      .set({ currencyCode: "USD" })
      .where(eq(documents.id, s.bill.id));
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "unsupported" });
    expect((await flagOf(s.flag.id)).status).toBe(DOCUMENT_FLAG_STATUS.OPEN);
    expect(await trace()).toHaveLength(0);
  });

  it("a second click finds the flag closed, writes nothing, and leaves one audit row", async () => {
    const s = await seed();
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "resolved" });
    expect(await use(s.flag.id, confirm())).toEqual({
      kind: "unsupported",
      reason: "already_settled",
    });
    expect(await trace()).toHaveLength(1);
  });

  it("rolls back when the record can no longer be linked", async () => {
    const s = await seed({
      doc: { status: INBOX_ITEM_STATUS.IGNORED },
    });
    expect(await use(s.flag.id, confirm())).toEqual({ kind: "not_found" });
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

    expect(await run()).toEqual({ kind: "unsupported" });
    expect(await run({ userId: "u1" })).toEqual({ kind: "unsupported" });
    expect(await run({ expected: confirm() })).toEqual({ kind: "unsupported" });
    await expectUntouched(s, { total: "124.00", taxAmount: "24.00" });
  });

  describe("the card and the action agree", () => {
    const cases: [
      string,
      {
        bill?: TypedPurchase;
        doc?: Partial<typeof inboxItems.$inferInsert>;
        fill?: [string, string];
        shown: boolean;
      },
    ][] = [
      [
        "a VAT-only difference",
        { bill: { taxAmount: "13.00", taxRate: "11.71" }, shown: true },
      ],
      [
        "30 VAT against 24",
        { doc: { bookedVat: "30.00" }, fill: ["124.00", "30.00"], shown: true },
      ],
      [
        "a zero-total bill",
        { bill: { total: "0.00", taxAmount: "0.00" }, shown: true },
      ],
      [
        "a USD record on a USD bill",
        {
          bill: { currencyCode: "USD" },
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
        "an invoice record on a supplier credit",
        { bill: { total: "-50.00", taxAmount: "9.68" }, shown: false },
      ],
      [
        "a credit note record on a bill",
        { doc: { kind: "supplier_credit" }, shown: false },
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
      const s = await seed({ bill: spec.bill, doc: spec.doc });
      const before = await billOf(s.bill.id);
      const fill = fillOf(...(spec.fill ?? (["124.00", "24.00"] as const)));
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter((r) => r.inboxItemId === s.doc.id),
        fill,
      );
      const result = await resolveFlag(orgId, s.flag.id, "use_source", fill, {
        userId: "u1",
        expected:
          row.sourceChange ??
          confirm({
            expenseTotal: before.total,
            expenseVat: before.taxAmount,
          }),
      });
      expect(Boolean(row.sourceChange)).toBe(spec.shown);
      expect(result.kind).toBe(spec.shown ? "resolved" : "unsupported");
    });

    it("a record linked to another bill", async () => {
      const other = await seedBill(db(), orgId);
      const s = await seed({ doc: {} });
      await db()
        .update(inboxItems)
        .set({
          documentId: other.id,
          status: INBOX_ITEM_STATUS.MATCHED,
        })
        .where(and(eq(inboxItems.id, s.doc.id)));
      const fill = fillOf("124.00", "24.00");
      const [row] = await describeExceptions(
        orgId,
        (await listExceptions(orgId)).filter((r) => r.inboxItemId === s.doc.id),
        fill,
      );
      expect(row.sourceChange).toBeNull();
      const read = async () => ({
        bills: await db()
          .select()
          .from(documents)
          .where(eq(documents.orgId, orgId))
          .orderBy(documents.id),
        flag: await db()
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.id, s.flag.id)),
      });
      const before = await read();
      expect(await use(s.flag.id, confirm(), fill)).toEqual({
        kind: "unsupported",
      });
      expect(await read()).toEqual(before);
      expect((await docOf(s.doc.id)).documentId).toBe(other.id);
    });
  });
});
