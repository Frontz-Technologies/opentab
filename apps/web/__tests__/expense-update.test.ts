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
import {
  expenseCategories,
  expenseGroups,
  expenseItems,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";

const { dbHolder, getSessionMock, fxMock } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  fxMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/activities/record", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/fx", () => ({ getFxRateWithFallback: fxMock }));

import {
  updateExpense,
  createExpense,
  deleteExpense,
  uploadAndExtractReceipt,
} from "@/app/(app)/expenses/actions";

const line = (over: Record<string, string> = {}) => ({
  name: "Item",
  quantity: "1",
  unitPrice: "100.00",
  taxRate: "24.00",
  ...over,
});

describe("updateExpense", () => {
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

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "exp-upd");
    otherOrgId = await seedOrg(ctx.db, "exp-upd-other");
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [c1] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "U-1", name: "One" })
      .returning();
    const [c2] = await ctx.db
      .insert(expenseCategories)
      .values({
        orgId: otherOrgId,
        groupCode: "other",
        code: "U-2",
        name: "Two",
      })
      .returning();
    categoryId = c1.id;
    otherCategoryId = c2.id;
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    getSessionMock.mockResolvedValue(session());
    fxMock.mockReset();
    fxMock.mockResolvedValue({ rate: 1.1 });
  });

  const form = (
    items: unknown[],
    fields: Record<string, string> = {},
  ): FormData => {
    const fd = new FormData();
    fd.set("categoryId", categoryId);
    fd.set("expenseDate", "2026-03-10");
    fd.set("currencyCode", "EUR");
    fd.set("usesInclusiveTax", "false");
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    fd.set(
      "items",
      JSON.stringify(
        items.map((it, i) => ({ sortOrder: i, ...(it as object) })),
      ),
    );
    return fd;
  };

  const rowOf = async (id: string) => {
    const [row] = await dbHolder.current
      .select()
      .from(expenses)
      .where(eq(expenses.id, id));
    return row;
  };
  const itemsOf = (id: string) =>
    dbHolder.current
      .select()
      .from(expenseItems)
      .where(eq(expenseItems.expenseId, id))
      .orderBy(expenseItems.sortOrder);

  /** Sends each line with the id of the stored line at the same position. */
  const withStoredIds = async (id: string, items: unknown[]) => {
    const stored = await itemsOf(id);
    return items.map((it, i) => ({ id: stored[i]?.id, ...(it as object) }));
  };

  it("changes fields and lines, and the header equals the line sums", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const result = await updateExpense(
      e.id,
      form(
        [
          line(),
          line({ name: "Second", unitPrice: "10.50", taxRate: "13.00" }),
        ],
        {
          notes: "n",
          supplierInvoiceNumber: "X9",
          expenseDate: "2026-04-01",
        },
      ),
    );
    expect(result).toEqual({ success: true });
    const row = await rowOf(e.id);
    const lines = await itemsOf(e.id);
    expect(lines.map((l) => l.name)).toEqual(["Item", "Second"]);
    expect(row.notes).toBe("n");
    expect(row.supplierInvoiceNumber).toBe("X9");
    const sum = (f: "taxAmount" | "lineTotal") =>
      lines.reduce((a, l) => a + Math.round(Number(l[f]) * 100), 0) / 100;
    expect(Number(row.taxAmount)).toBeCloseTo(sum("taxAmount"), 2);
    expect(Number(row.total)).toBeCloseTo(sum("lineTotal"), 2);
    expect(Number(row.subtotal) + Number(row.taxAmount)).toBeCloseTo(
      Number(row.total),
      2,
    );
  });

  it("rolls back when a line fails to save", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const before = await rowOf(e.id);
    // The quantity does not fit the column, the total is 0.
    const result = await updateExpense(
      e.id,
      form([line({ quantity: "99999999999", unitPrice: "0.00" })], {
        notes: "must not stay",
      }),
    );
    expect(result).toEqual({ success: false, error: { _: ["saveFailed"] } });
    const after = await rowOf(e.id);
    expect(after.notes).toBe(before.notes);
    expect(after.total).toBe("124.00");
    expect(await itemsOf(e.id)).toHaveLength(1);
  });

  it("keeps the rate when only notes change", async () => {
    const e = await seedExpense(dbHolder.current, orgId, {
      currencyCode: "USD",
      exchangeRate: "1.234567",
    });
    await updateExpense(
      e.id,
      form([line()], { currencyCode: "USD", notes: "x" }),
    );
    expect((await rowOf(e.id)).exchangeRate).toBe("1.234567");
    expect(fxMock).not.toHaveBeenCalled();
  });

  it("refreshes the rate when the date or the currency changes", async () => {
    const e = await seedExpense(dbHolder.current, orgId, {
      currencyCode: "USD",
      exchangeRate: "1.234567",
    });
    await updateExpense(
      e.id,
      form([line()], { currencyCode: "usd", expenseDate: "2026-03-12" }),
    );
    const row = await rowOf(e.id);
    expect(row.exchangeRate).toBe("1.100000");
    expect(row.currencyCode).toBe("USD");
  });

  it("saves nothing when a needed rate is unavailable", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    fxMock.mockRejectedValue(new Error("no rate"));
    const down = await updateExpense(
      e.id,
      form([line()], { currencyCode: "USD", notes: "x" }),
    );
    expect(down).toEqual({ success: false, error: { _: ["rateUnavailable"] } });
    const odd = await updateExpense(
      e.id,
      form([line()], { currencyCode: "XYZ" }),
    );
    expect(odd).toEqual({ success: false, error: { _: ["rateUnavailable"] } });
    const row = await rowOf(e.id);
    expect(row.currencyCode).toBe("EUR");
    expect(row.notes).toBeNull();
  });

  it("refuses a changed currency that has no rate source", async () => {
    const e = await seedExpense(dbHolder.current, orgId, {
      currencyCode: "USD",
      exchangeRate: "1.234567",
    });
    const result = await updateExpense(
      e.id,
      form([line()], { currencyCode: "XYZ" }),
    );
    expect(result).toEqual({
      success: false,
      error: { _: ["rateUnavailable"] },
    });
    expect(fxMock).not.toHaveBeenCalled();
    const row = await rowOf(e.id);
    expect(row.currencyCode).toBe("USD");
    expect(row.exchangeRate).toBe("1.234567");
  });

  it("sets the rate to 1 when the currency becomes the org currency", async () => {
    const e = await seedExpense(dbHolder.current, orgId, {
      currencyCode: "USD",
      exchangeRate: "1.234567",
    });
    await updateExpense(e.id, form([line()], { currencyCode: "EUR" }));
    expect((await rowOf(e.id)).exchangeRate).toBe("1.000000");
    expect(fxMock).not.toHaveBeenCalled();
  });

  it("stores the lines in the order sent, whatever sortOrder they carry", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const fd = form([
      line({ name: "B" }),
      line({ name: "A" }),
      line({ name: "C" }),
    ]);
    fd.set(
      "items",
      JSON.stringify(
        ["B", "A", "C"].map((name, i) => ({
          ...line({ name }),
          sortOrder: 9 - i * 4,
        })),
      ),
    );
    await updateExpense(e.id, fd);
    const lines = await itemsOf(e.id);
    expect(lines.map((l) => [l.name, l.sortOrder])).toEqual([
      ["B", 0],
      ["A", 1],
      ["C", 2],
    ]);
  });

  it("leaves number, source and hash alone", async () => {
    const e = await seedExpense(dbHolder.current, orgId, {
      source: "mydata",
      fileHash: "abc",
    });
    await updateExpense(e.id, form([line()], { notes: "y" }));
    const row = await rowOf(e.id);
    expect(row.expenseNumber).toBe(e.expenseNumber);
    expect(row.source).toBe("mydata");
    expect(row.fileHash).toBe("abc");
  });

  it("refuses a save from a stale page, then accepts the new version", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const loaded = String((await rowOf(e.id)).updatedAt.getTime());
    const first = await updateExpense(
      e.id,
      form([line()], { version: loaded, notes: "a" }),
    );
    expect(first).toEqual({ success: true });
    const stale = await updateExpense(
      e.id,
      form([line()], { version: loaded, notes: "b" }),
    );
    expect(stale).toMatchObject({
      success: false,
      error: { _: ["changedElsewhere"] },
    });
    const current = (stale as { version: string }).version;
    expect((await rowOf(e.id)).notes).toBe("a");
    const retry = await updateExpense(
      e.id,
      form([line()], { version: current, notes: "b" }),
    );
    expect(retry).toEqual({ success: true });
    expect((await rowOf(e.id)).notes).toBe("b");
  });

  it("refuses a save after a source record was linked", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    await dbHolder.current.insert(inboundDocuments).values({
      direction: "purchase",
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      externalRef: `L-${e.id}`,
      amount: "124.00",
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: e.id,
    });
    const result = await updateExpense(
      e.id,
      form([line({ unitPrice: "200.00" })], { currencyCode: "eur" }),
    );
    expect(result).toEqual({ success: false, error: { _: ["amountLocked"] } });
    expect((await rowOf(e.id)).total).toBe("124.00");
  });

  describe("saved amounts that do not recompute", () => {
    // After "use document amount" the lines are scaled to the document total,
    // so the stored amounts no longer equal quantity x price x rate.
    const seedScaled = async () => {
      const e = await seedExpense(dbHolder.current, orgId, {
        total: "130.00",
        subtotal: "104.00",
        taxAmount: "26.00",
      });
      await dbHolder.current
        .update(expenseItems)
        .set({ taxAmount: "26.00", lineTotal: "130.00" })
        .where(eq(expenseItems.expenseId, e.id));
      return e;
    };
    const link = (expenseId: string) =>
      dbHolder.current.insert(inboundDocuments).values({
        direction: "purchase",
        orgId,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        externalRef: `S-${expenseId}`,
        amount: "130.00",
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
        matchedExpenseId: expenseId,
      });

    it("saves a note on a locked expense and keeps the stored amounts", async () => {
      const e = await seedScaled();
      await link(e.id);
      const result = await updateExpense(
        e.id,
        form(await withStoredIds(e.id, [line({ name: "Renamed" })]), {
          notes: "only a note",
        }),
      );
      expect(result).toEqual({ success: true });
      const row = await rowOf(e.id);
      expect(row.notes).toBe("only a note");
      expect([row.subtotal, row.taxAmount, row.total]).toEqual([
        "104.00",
        "26.00",
        "130.00",
      ]);
      const [item] = await itemsOf(e.id);
      expect(item.name).toBe("Renamed");
      expect([item.taxAmount, item.lineTotal]).toEqual(["26.00", "130.00"]);
    });

    it("keeps the stored amounts of an unlocked expense too", async () => {
      const e = await seedScaled();
      await updateExpense(
        e.id,
        form(await withStoredIds(e.id, [line()]), { notes: "n" }),
      );
      expect((await rowOf(e.id)).total).toBe("130.00");
    });

    it("recomputes when a price changes", async () => {
      const e = await seedScaled();
      await updateExpense(e.id, form([line({ unitPrice: "200.00" })]));
      const row = await rowOf(e.id);
      expect(row.total).toBe("248.00");
      expect((await itemsOf(e.id))[0].lineTotal).toBe("248.00");
    });

    // Two lines whose stored amounts do not recompute: A is 10.00 at 24 %
    // (recomputes to 12.40, stored 12.50) and B is 20.00 at 24 % (recomputes
    // to 24.80, stored 25.00). The header is 37.50, the sum of the stored lines.
    const seedTwoScaled = async () => {
      const e = await seedExpense(dbHolder.current, orgId, {
        total: "37.50",
        subtotal: "30.00",
        taxAmount: "7.50",
      });
      await dbHolder.current
        .delete(expenseItems)
        .where(eq(expenseItems.expenseId, e.id));
      await dbHolder.current.insert(expenseItems).values([
        {
          expenseId: e.id,
          sortOrder: 0,
          name: "A",
          unitPrice: "10.00",
          taxRate: "24.00",
          taxAmount: "2.50",
          lineTotal: "12.50",
        },
        {
          expenseId: e.id,
          sortOrder: 1,
          name: "B",
          unitPrice: "20.00",
          taxRate: "24.00",
          taxAmount: "5.00",
          lineTotal: "25.00",
        },
      ]);
      return e;
    };
    const lineA = (aPrice = "10.00") => line({ name: "A", unitPrice: aPrice });
    const lineB = () => line({ name: "B", unitPrice: "20.00" });
    const twoLines = async (id: string, aPrice: string) =>
      form(await withStoredIds(id, [lineA(aPrice), lineB()]));
    const totalsOf = async (id: string) => {
      const row = await rowOf(id);
      return [row.subtotal, row.taxAmount, row.total];
    };

    it("keeps the other line's stored amounts when the first line is deleted", async () => {
      const e = await seedTwoScaled();
      const [, b] = await itemsOf(e.id);
      expect(
        await updateExpense(e.id, form([{ id: b.id, ...lineB() }])),
      ).toEqual({ success: true });
      const [only] = await itemsOf(e.id);
      expect([only.taxAmount, only.lineTotal]).toEqual(["5.00", "25.00"]);
      expect(await totalsOf(e.id)).toEqual(["20.00", "5.00", "25.00"]);
    });

    it("keeps the header and the amounts when two lines swap places", async () => {
      const e = await seedTwoScaled();
      const [a, b] = await itemsOf(e.id);
      const swapped = form([
        { id: b.id, ...lineB() },
        { id: a.id, ...lineA() },
      ]);
      expect(await updateExpense(e.id, swapped)).toEqual({ success: true });
      const [first, second] = await itemsOf(e.id);
      expect([first.name, first.lineTotal]).toEqual(["B", "25.00"]);
      expect([second.name, second.lineTotal]).toEqual(["A", "12.50"]);
      expect(await totalsOf(e.id)).toEqual(["30.00", "7.50", "37.50"]);
    });

    it("saves a swap on an expense linked to a received document", async () => {
      const e = await seedTwoScaled();
      await link(e.id);
      const [a, b] = await itemsOf(e.id);
      const swapped = form([
        { id: b.id, ...lineB() },
        { id: a.id, ...lineA() },
      ]);
      expect(await updateExpense(e.id, swapped)).toEqual({ success: true });
      expect((await rowOf(e.id)).total).toBe("37.50");
    });

    it("treats a made-up id and another expense's line id as new lines", async () => {
      const e = await seedTwoScaled();
      const other = await seedTwoScaled();
      const [otherA] = await itemsOf(other.id);
      const result = await updateExpense(
        e.id,
        form([
          { id: "00000000-0000-4000-8000-000000000001", ...lineA() },
          { id: otherA.id, ...lineB() },
        ]),
      );
      expect(result).toEqual({ success: true });
      const [a, b] = await itemsOf(e.id);
      expect([a.lineTotal, b.lineTotal]).toEqual(["12.40", "24.80"]);
      // The other expense's line is untouched.
      expect((await itemsOf(other.id))[0].id).toBe(otherA.id);
    });

    it("tells two identical lines apart by id, and a repeated id counts once", async () => {
      const e = await seedExpense(dbHolder.current, orgId, {
        total: "25.10",
        subtotal: "20.00",
        taxAmount: "5.10",
      });
      await dbHolder.current
        .delete(expenseItems)
        .where(eq(expenseItems.expenseId, e.id));
      const stored = (lineTotal: string, sortOrder: number) => ({
        expenseId: e.id,
        sortOrder,
        name: "Same",
        unitPrice: "10.00",
        taxRate: "24.00",
        taxAmount: "2.50",
        lineTotal,
      });
      await dbHolder.current
        .insert(expenseItems)
        .values([stored("12.50", 0), stored("12.60", 1)]);
      const [, second] = await itemsOf(e.id);
      const sent = () => line({ name: "Same", unitPrice: "10.00" });
      // Delete the first: the second keeps its own 12.60, not the first's 12.50.
      await updateExpense(e.id, form([{ id: second.id, ...sent() }]));
      const [kept] = await itemsOf(e.id);
      expect(kept.lineTotal).toBe("12.60");
      // The same id twice: the first copy keeps it, the second is recomputed.
      await updateExpense(
        e.id,
        form([
          { id: kept.id, ...sent() },
          { id: kept.id, ...sent() },
        ]),
      );
      const rows = await itemsOf(e.id);
      expect(rows.map((r) => r.lineTotal)).toEqual(["12.60", "12.40"]);
    });

    it("recomputes only the line that changed", async () => {
      const e = await seedTwoScaled();
      expect(await updateExpense(e.id, await twoLines(e.id, "10.50"))).toEqual({
        success: true,
      });
      const [a, b] = await itemsOf(e.id);
      // A: 10.50 + 2.52 = 13.02. B keeps its stored 5.00 / 25.00.
      expect([a.taxAmount, a.lineTotal]).toEqual(["2.52", "13.02"]);
      expect([b.taxAmount, b.lineTotal]).toEqual(["5.00", "25.00"]);
      const row = await rowOf(e.id);
      expect([row.subtotal, row.taxAmount, row.total]).toEqual([
        "30.50",
        "7.52",
        "38.02",
      ]);
    });

    it("lets a locked expense change a line when the total stays", async () => {
      const e = await seedTwoScaled();
      await link(e.id);
      // A at 10.08 gives 10.08 + 2.42 = 12.50, so with B kept the total is 37.50.
      expect(await updateExpense(e.id, await twoLines(e.id, "10.08"))).toEqual({
        success: true,
      });
      const row = await rowOf(e.id);
      expect([row.subtotal, row.taxAmount, row.total]).toEqual([
        "30.08",
        "7.42",
        "37.50",
      ]);
      expect((await itemsOf(e.id))[1].lineTotal).toBe("25.00");
    });

    it("refuses a locked change that moves the total", async () => {
      const e = await seedTwoScaled();
      await link(e.id);
      expect(await updateExpense(e.id, await twoLines(e.id, "10.50"))).toEqual({
        success: false,
        error: { _: ["amountLocked"] },
      });
    });

    it("recomputes when the tax mode changes", async () => {
      const e = await seedScaled();
      await updateExpense(
        e.id,
        form([line()], { usesInclusiveTax: "true", notes: "n" }),
      );
      expect((await rowOf(e.id)).total).toBe("100.00");
    });
  });

  it("gives not found for another org, an unknown id and a bad id", async () => {
    const e = await seedExpense(dbHolder.current, otherOrgId);
    for (const id of [e.id, "00000000-0000-4000-8000-000000000000", "nope"]) {
      expect(await updateExpense(id, form([line()]))).toEqual({
        success: false,
        error: { _: ["notFound"] },
      });
    }
    expect((await rowOf(e.id)).notes).toBeNull();
  });

  it("refuses another org's category", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    const result = await updateExpense(
      e.id,
      form([line()], { categoryId: otherCategoryId }),
    );
    expect(result).toEqual({
      success: false,
      error: { _: ["referenceNotFound"] },
    });
  });

  it("refuses an accountant on every write action", async () => {
    getSessionMock.mockResolvedValue(session("accountant"));
    const e = await seedExpense(dbHolder.current, orgId);
    expect(await updateExpense(e.id, form([line()], { notes: "z" }))).toEqual({
      success: false,
      error: { _: ["forbidden"] },
    });
    expect(await createExpense(form([line()]))).toEqual({
      success: false,
      error: { _: ["forbidden"] },
    });
    expect(await deleteExpense(e.id)).toEqual({
      success: false,
      error: "forbidden",
    });
    const fd = new FormData();
    fd.set("file", new File(["x"], "a.pdf"));
    expect(await uploadAndExtractReceipt(fd)).toEqual({
      success: false,
      error: "forbidden",
    });
    const row = await rowOf(e.id);
    expect(row.notes).toBeNull();
  });
});
