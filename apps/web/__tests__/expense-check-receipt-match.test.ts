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
import { expenses, inboundDocuments } from "@opentab/db/schema";
import en from "../messages/en.json";
import { contacts } from "@opentab/db/schema";
import { seedExpense, seedOrg, storedRow } from "./helpers/documents-fixtures";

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
vi.mock("@/lib/documents/lock", async (original) => {
  const real = await original<typeof import("@/lib/documents/lock")>();
  return {
    ...real,
    withOrgLock: (...args: Parameters<typeof real.withOrgLock>) => {
      lockSpy();
      return real.withOrgLock(...args);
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

import { checkReceiptMatch } from "@/app/(app)/expenses/actions";

/** What the read gave for a receipt of the document `seedExpense` makes. */
const read = {
  contactId: null as string | null,
  vendorName: "Supplier SA",
  vendorVat: "EL123456789",
  documentNumber: "TPY12",
  date: "2026-03-10",
  totalAmount: "124.00",
  currency: "EUR",
};

describe("checkReceiptMatch", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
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

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  beforeEach(async () => {
    lockSpy.mockClear();
    orgId = await seedOrg(db(), `check-receipt-${(n += 1)}-${randomUUID()}`);
    getSessionMock.mockResolvedValue(sessionFor(orgId));
  });

  it("names the expense the receipt is of, and writes nothing and takes no lock", async () => {
    const e = await seedExpense(db(), orgId);
    const before = await rowCounts();
    const result = await checkReceiptMatch(read);
    expect(result).toMatchObject({
      success: true,
      match: { kind: "same", items: [{ id: e.id, type: "expense" }] },
    });
    expect(await rowCounts()).toEqual(before);
    expect(lockSpy).not.toHaveBeenCalled();
  });

  it("shows the differences when the number is known but the total is not the same", async () => {
    await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({ ...read, totalAmount: "150.00" });
    expect(result).toMatchObject({
      success: true,
      match: { kind: "similar" },
    });
    if (!result.success || !result.match) throw new Error("no panel");
    expect(result.match.items[0].lines.join(" ")).toMatch(/Amount/);
  });

  it("judges the receipt by the saved contact the form switches to, not the printed VAT", async () => {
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
    const result = await checkReceiptMatch({
      ...read,
      contactId: contact.id,
      vendorVat: "EL999999999",
      date: "2026-03-25",
    });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });

  it("gives no panel for a receipt that is new", async () => {
    await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...read,
      documentNumber: "OTHER-99",
      totalAmount: "50.00",
    });
    expect(result).toEqual({ success: true, match: null });
  });

  it("gives no panel for a waiting record: the save links it", async () => {
    await storedRow(db(), orgId);
    const result = await checkReceiptMatch(read);
    expect(result).toEqual({ success: true, match: null });
  });

  it("does not see the documents of another organisation", async () => {
    const other = await seedOrg(db(), `check-receipt-other-${randomUUID()}`);
    await seedExpense(db(), other);
    const result = await checkReceiptMatch(read);
    expect(result).toEqual({ success: true, match: null });
  });

  it("is refused for an accountant", async () => {
    await seedExpense(db(), orgId);
    getSessionMock.mockResolvedValue(sessionFor(orgId, "accountant"));
    expect(await checkReceiptMatch(read)).toEqual({
      success: false,
      error: "forbidden",
    });
  });

  it("refuses fields that are not a read receipt", async () => {
    const result = await checkReceiptMatch({
      ...read,
      vendorName: "x".repeat(300),
    });
    expect(result).toEqual({ success: false, error: "invalid" });
  });

  it("treats a date that is not a real day, and an unreadable amount, as not read", async () => {
    const e = await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({
      ...read,
      date: "2026-13-45",
      totalAmount: "about 124",
      currency: null,
    });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });

  it("ignores a contact of another organisation", async () => {
    const other = await seedOrg(db(), `check-receipt-oc-${randomUUID()}`);
    const [contact] = await db()
      .insert(contacts)
      .values({
        orgId: other,
        displayName: "Elsewhere",
        type: "supplier",
        vatNumber: "555555555",
      })
      .returning();
    const e = await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({ ...read, contactId: contact.id });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });

  it("still checks when the date was read in a shape it does not know", async () => {
    const e = await seedExpense(db(), orgId);
    const result = await checkReceiptMatch({ ...read, date: "10/03/2026" });
    expect(result).toMatchObject({
      success: true,
      match: { items: [{ id: e.id }] },
    });
  });
});
