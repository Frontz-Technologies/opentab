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

import { updateExpense } from "@/app/(app)/expenses/actions";
import { getInputVat } from "@/lib/reports/queries";

// An expense imported from a CSV file has a subtotal, tax and total on the
// header and no line items. Its other fields must be editable without typing
// the money again.
describe("updateExpense on an expense without line items", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;

  const session = {
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role: "owner",
    org: { id: "", defaultCurrency: "EUR", countryCode: "GR" },
  };

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "exp-itemless");
    session.org.id = orgId;
    await ctx.db
      .insert(expenseGroups)
      .values({ code: "other", nameEn: "Other" })
      .onConflictDoNothing();
    const [c] = await ctx.db
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "IL-1", name: "One" })
      .returning();
    categoryId = c.id;
  });
  afterAll(async () => teardown());

  beforeEach(() => {
    getSessionMock.mockResolvedValue(session);
    fxMock.mockReset();
    fxMock.mockResolvedValue({ rate: 1.1 });
  });

  let n = 0;
  /** What the CSV importer writes: header amounts, no items. */
  const importedExpense = async (
    over: Partial<typeof expenses.$inferInsert> = {},
  ) => {
    n += 1;
    const [row] = await dbHolder.current
      .insert(expenses)
      .values({
        orgId,
        expenseNumber: `EXP-IL${n}`,
        expenseDate: "2026-03-10",
        subtotal: "80.65",
        taxAmount: "19.35",
        total: "100.00",
        source: "import",
        ...over,
      })
      .returning();
    return row;
  };

  const form = (
    items: unknown[] | undefined,
    fields: Record<string, string> = {},
  ): FormData => {
    const fd = new FormData();
    fd.set("categoryId", categoryId);
    fd.set("expenseDate", "2026-03-10");
    fd.set("currencyCode", "EUR");
    fd.set("usesInclusiveTax", "false");
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    if (items) {
      fd.set(
        "items",
        JSON.stringify(
          items.map((it, i) => ({ sortOrder: i, ...(it as object) })),
        ),
      );
    }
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
      .where(eq(expenseItems.expenseId, id));

  it("saves the other fields and keeps the stored amounts exactly", async () => {
    const e = await importedExpense({ usesInclusiveTax: true });
    const result = await updateExpense(
      e.id,
      form([], { notes: "Checked", usesInclusiveTax: "false" }),
    );
    expect(result).toEqual({ success: true });
    const row = await rowOf(e.id);
    expect(row.notes).toBe("Checked");
    expect(row.categoryId).toBe(categoryId);
    expect([row.subtotal, row.taxAmount, row.total]).toEqual([
      "80.65",
      "19.35",
      "100.00",
    ]);
    // The flag describes how the amounts were entered: it stays with them.
    expect(row.usesInclusiveTax).toBe(true);
    expect(await itemsOf(e.id)).toHaveLength(0);
  });

  it("also saves when the form sends no items field", async () => {
    const e = await importedExpense();
    const result = await updateExpense(e.id, form(undefined, { notes: "x" }));
    expect(result).toEqual({ success: true });
    expect((await rowOf(e.id)).total).toBe("100.00");
  });

  it("ignores totals a client tries to send", async () => {
    const e = await importedExpense();
    const result = await updateExpense(
      e.id,
      form([], {
        notes: "sent",
        total: "1.00",
        subtotal: "1.00",
        taxAmount: "0.00",
      }),
    );
    expect(result).toEqual({ success: true });
    const row = await rowOf(e.id);
    expect(row.notes).toBe("sent");
    expect([row.subtotal, row.taxAmount, row.total]).toEqual([
      "80.65",
      "19.35",
      "100.00",
    ]);
  });

  it("keeps the amounts when the currency changes, and gets a new rate", async () => {
    const e = await importedExpense();
    await updateExpense(e.id, form([], { currencyCode: "USD" }));
    const row = await rowOf(e.id);
    expect(row.currencyCode).toBe("USD");
    expect(row.total).toBe("100.00");
    expect(row.exchangeRate).toBe("1.100000");
  });

  it("a save with line items replaces the amounts as usual", async () => {
    const e = await importedExpense();
    const result = await updateExpense(
      e.id,
      form([
        { name: "Item", quantity: "1", unitPrice: "50.00", taxRate: "24.00" },
      ]),
    );
    expect(result).toEqual({ success: true });
    expect((await rowOf(e.id)).total).toBe("62.00");
    expect(await itemsOf(e.id)).toHaveLength(1);
  });

  it("an expense that has items can never be saved without them", async () => {
    const e = await seedExpense(dbHolder.current, orgId);
    for (const items of [[], undefined]) {
      expect(await updateExpense(e.id, form(items, { notes: "z" }))).toEqual({
        success: false,
        error: { _: ["itemsRequired"] },
      });
    }
    const row = await rowOf(e.id);
    expect(row.notes).toBeNull();
    expect(row.total).toBe("124.00");
    expect(await itemsOf(e.id)).toHaveLength(1);
  });

  it("an expense linked to a received document keeps its total", async () => {
    const e = await importedExpense();
    await dbHolder.current.insert(inboundDocuments).values({
      direction: "purchase",
      orgId,
      countryCode: "GR",
      kind: "invoice",
      source: "mydata_received",
      externalRef: `MARK-IL-${e.id}`,
      amount: "100.00",
      currency: "EUR",
      issueDate: "2026-03-10",
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      matchedExpenseId: e.id,
    });
    expect(await updateExpense(e.id, form([], { notes: "ok" }))).toEqual({
      success: true,
    });
    expect((await rowOf(e.id)).notes).toBe("ok");
    expect(
      await updateExpense(e.id, form([], { currencyCode: "USD" })),
    ).toEqual({ success: false, error: { _: ["amountLocked"] } });
    expect((await rowOf(e.id)).currencyCode).toBe("EUR");
  });

  it("a save without lines leaves the input VAT report as it was; entering a line keeps the rate", async () => {
    const e = await importedExpense({ expenseDate: "2031-07-10" });
    const range = [new Date("2031-07-01"), new Date("2031-07-31")] as const;
    // An expense without lines counts from its header.
    const before = await getInputVat(orgId, ...range, dbHolder.current);
    expect(before.map((r) => r.rate)).toEqual([24]);
    const result = await updateExpense(
      e.id,
      form([], { notes: "vat", expenseDate: "2031-07-10" }),
    );
    expect(result).toEqual({ success: true });
    expect(await getInputVat(orgId, ...range, dbHolder.current)).toEqual(
      before,
    );

    await updateExpense(
      e.id,
      form(
        [
          {
            name: "Item",
            quantity: "1",
            unitPrice: "100.00",
            taxRate: "24.00",
          },
        ],
        { expenseDate: "2031-07-10" },
      ),
    );
    const after = await getInputVat(orgId, ...range, dbHolder.current);
    expect(after.map((r) => r.rate)).toEqual([24]);
  });
});
