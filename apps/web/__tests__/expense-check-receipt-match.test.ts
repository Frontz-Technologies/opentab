import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";
import { count } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { createTranslator } from "next-intl";
import {
  contacts,
  expenseCategories,
  expenses,
  inboundDocuments,
} from "@opentab/db/schema";
import en from "../messages/en.json";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

const { dbHolder, getSessionMock, lockSpy } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  getSessionMock: vi.fn(),
  lockSpy: vi.fn(),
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
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
vi.mock("@/lib/documents/lock", async (original) => {
  const real = await original<typeof import("@/lib/documents/lock")>();
  const serial = serialReentrantLock();
  return {
    ...real,
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>) => {
      lockSpy();
      return serial(orgId, fn);
    },
  };
});
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({
      locale: "en",
      messages: en,
      namespace: namespace as never,
    }),
  getFormatter: async () => ({
    dateTime: (d: Date, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en", o).format(d),
  }),
}));

import { checkReceiptMatch, createExpense } from "@/app/(app)/expenses/actions";
import type { ReceiptForm } from "@/app/(app)/expenses/check-receipt-match";

/** The form after the read, for the document `seedExpense` makes: 100.00 + 24% = 124.00. */
const form = {
  contactId: null as string | null,
  contactName: "Supplier SA",
  contactVatNumber: "123456789",
  supplierInvoiceNumber: "TPY12",
  expenseDate: "2026-03-10",
  currencyCode: "EUR",
  usesInclusiveTax: false,
  /** Which differences are values the receipt gave, not the user. */
  receiptFields: [
    "number",
    "date",
    "currency",
    "party",
    "amount",
    "vat",
  ] as ReceiptForm["receiptFields"],
  items: [
    {
      sortOrder: 0,
      name: "Item",
      quantity: "1",
      unitPrice: "100.00",
      taxRate: "24.00",
    },
  ],
};
type Form = typeof form;

describe("checkReceiptMatch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let categoryId: string;
  let n = 0;
  const db = () => dbHolder.current;
  const sessionFor = (org: string, role = "owner") => ({
    user: { id: "u1", email: "u1@e", name: "User", locale: "en" },
    role,
    org: { id: org, defaultCurrency: "EUR", countryCode: "GR" },
  });
  const rowCounts = async () => {
    const [e] = await db().select({ n: count() }).from(expenses);
    const [i] = await db().select({ n: count() }).from(inboundDocuments);
    return [e.n, i.n];
  };
  const ids = (match: { items: { id: string }[] } | null | undefined) =>
    (match?.items ?? []).map((i) => i.id);

  /** What Save answers for the same form: the ids it names, or none when it saves. */
  const saveSays = async (f: Form) => {
    const fd = new FormData();
    fd.set("attemptId", randomUUID());
    fd.set("categoryId", categoryId);
    fd.set("expenseDate", f.expenseDate);
    fd.set("currencyCode", f.currencyCode);
    fd.set("usesInclusiveTax", String(f.usesInclusiveTax));
    fd.set("supplierInvoiceNumber", f.supplierInvoiceNumber);
    fd.set("contactName", f.contactName);
    fd.set("contactVatNumber", f.contactVatNumber);
    if (f.contactId) fd.set("contactId", f.contactId);
    fd.set(
      "items",
      JSON.stringify(f.items.map((i, sortOrder) => ({ ...i, sortOrder }))),
    );
    const result = await createExpense(fd);
    return ids("match" in result ? result.match : null);
  };

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  beforeEach(async () => {
    lockSpy.mockClear();
    orgId = await seedOrg(db(), `check-receipt-${(n += 1)}-${randomUUID()}`);
    const [c] = await db()
      .insert(expenseCategories)
      .values({ orgId, groupCode: "other", code: "T-1", name: "One" })
      .returning();
    categoryId = c.id;
    getSessionMock.mockResolvedValue(sessionFor(orgId));
  });

  it("names the expense the receipt is of, and writes nothing and takes no lock", async () => {
    const e = await seedExpense(db(), orgId);
    const before = await rowCounts();
    const result = await checkReceiptMatch(form);
    expect(result).toMatchObject({
      success: true,
      match: { kind: "same", items: [{ id: e.id, type: "expense" }] },
    });
    expect(await rowCounts()).toEqual(before);
    expect(lockSpy).not.toHaveBeenCalled();
  });

  it("shows the differences when the number is known but the total is not the same", async () => {
    await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...form,
      items: [{ ...form.items[0], unitPrice: "150.00" }],
    });
    expect(result).toMatchObject({ success: true, match: { kind: "similar" } });
    if (!result.success || !result.match) throw new Error("no panel");
    // The values are the receipt's, not typed by the user.
    expect(result.match.items[0].lines).toEqual([
      "Amount: the receipt says €186,00, on record €124,00",
      "VAT: the receipt says €36,00, on record €24,00",
    ]);
  });

  it('says "you typed" for a value the user had put in before the upload', async () => {
    await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...form,
      receiptFields: ["number"],
      items: [{ ...form.items[0], unitPrice: "40.00" }],
    });
    if (!result.success || !result.match) throw new Error("no panel");
    expect(result.match.items[0].lines).toEqual([
      "Amount: you typed €49,60, on record €124,00",
      "VAT: you typed €9,60, on record €24,00",
    ]);
  });

  it("gives no panel for a receipt that is new", async () => {
    await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...form,
      supplierInvoiceNumber: "OTHER-99",
      items: [{ ...form.items[0], unitPrice: "40.00" }],
    });
    expect(result).toEqual({ success: true, match: null });
  });

  it("gives no panel for a waiting record: the save links it", async () => {
    await storedRow(db(), orgId);
    expect(await checkReceiptMatch(form)).toEqual({
      success: true,
      match: null,
    });
  });

  it("does not see the documents of another organisation", async () => {
    const other = await seedOrg(db(), `check-receipt-other-${randomUUID()}`);
    await seedExpense(db(), other);
    expect(await checkReceiptMatch(form)).toEqual({
      success: true,
      match: null,
    });
  });

  it("is refused for an accountant", async () => {
    await seedExpense(db(), orgId);
    getSessionMock.mockResolvedValue(sessionFor(orgId, "accountant"));
    expect(await checkReceiptMatch(form)).toEqual({
      success: false,
      error: "forbidden",
    });
  });

  it("refuses a form that is not one", async () => {
    expect(
      await checkReceiptMatch({ ...form, contactName: "x".repeat(300) }),
    ).toEqual({ success: false, error: "invalid" });
    expect(
      await checkReceiptMatch({
        ...form,
        items: [{ quantity: "1" }],
      }),
    ).toEqual({ success: false, error: "invalid" });
  });

  it("treats a date that is not a real day as unread", async () => {
    const e = await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...form,
      expenseDate: "2026-02-30",
    });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });

  it("ignores a contact of another organisation", async () => {
    const other = await seedOrg(db(), `check-receipt-oc-${randomUUID()}`);
    const [theirs] = await db()
      .insert(contacts)
      .values({
        orgId: other,
        displayName: "Elsewhere",
        type: "supplier",
        vatNumber: "555555555",
      })
      .returning();
    const e = await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...form,
      contactId: theirs.id,
    });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });

  describe("a line whose VAT rate was not read", () => {
    it("is not compared as 0% VAT when prices exclude it", async () => {
      const e = await seedExpense(db(), orgId);
      const result = await checkReceiptMatch({
        ...form,
        items: [{ ...form.items[0], taxRate: "" }],
      });
      // 100.00 + unknown VAT: no amount, so no false "Amount" difference.
      expect(result).toMatchObject({
        success: true,
        match: { kind: "same", items: [{ id: e.id }] },
      });
    });

    it("keeps the total but not the VAT when prices include it", async () => {
      const e = await seedExpense(db(), orgId);
      const result = await checkReceiptMatch({
        ...form,
        usesInclusiveTax: true,
        items: [{ ...form.items[0], unitPrice: "124.00", taxRate: "" }],
      });
      expect(result).toMatchObject({
        success: true,
        match: { kind: "same", items: [{ id: e.id }] },
      });
    });

    it("still shows a total that is not the same", async () => {
      await seedExpense(db(), orgId);
      const result = await checkReceiptMatch({
        ...form,
        usesInclusiveTax: true,
        items: [{ ...form.items[0], unitPrice: "150.00", taxRate: "" }],
      });
      expect(result).toMatchObject({
        success: true,
        match: { kind: "similar" },
      });
    });
  });

  describe("gives the decision Save gives for the same form", () => {
    it("when the user typed a number before the upload", async () => {
      // The number typed stays: the form says MINE-1, not the receipt's TPY12.
      await seedExpense(db(), orgId);
      const typed = { ...form, supplierInvoiceNumber: "MINE-1" };
      const check = await checkReceiptMatch(typed);
      expect(check).toMatchObject({ success: true });
      expect(check.success && ids(check.match)).toEqual(await saveSays(typed));
    });

    it("when the user chose a saved contact before the upload", async () => {
      // Only the saved contact's tax ID links these two: the date is 15 days off.
      const e = await seedExpense(db(), orgId);
      const [contact] = await db()
        .insert(contacts)
        .values({
          orgId,
          displayName: "Supplier SA",
          type: "supplier",
          vatNumber: "123456789",
        })
        .returning();
      const chosen = {
        ...form,
        contactId: contact.id,
        contactVatNumber: "",
        expenseDate: "2026-03-25",
      };
      const check = await checkReceiptMatch(chosen);
      expect(check.success && ids(check.match)).toEqual([e.id]);
      expect(await saveSays(chosen)).toEqual([e.id]);
    });
  });
});
