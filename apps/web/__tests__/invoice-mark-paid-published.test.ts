import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  organisations,
  contacts,
  invoices,
  INVOICE_STATUS,
} from "@opentab/db/schema";
import { getOutstanding } from "@/lib/reports/queries";

// A published invoice is a real receivable (it counts in outstanding), so it
// must be possible to mark it as paid without emailing the client.

const { dbHolder, getSessionMock } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown },
  getSessionMock: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/country/submit-invoice", () => ({
  submitInvoiceThroughPlugins: vi.fn().mockResolvedValue([]),
  cancelInvoiceOnPlugins: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/activities/record", () => ({
  recordActivity: vi.fn().mockResolvedValue(undefined),
}));

import { markAsPaid } from "@/app/(app)/invoices/actions";

type TestDb = Awaited<ReturnType<typeof createTestDb>>["db"];

describe("markAsPaid on a published invoice", () => {
  let db: TestDb;
  let teardown: () => Promise<void>;
  let orgA: string;
  let orgB: string;

  const session = (orgId: string) => ({
    user: { id: "u1", email: "u@example.test", name: "U", locale: "en" },
    role: "owner",
    org: { id: orgId, countryCode: "GR" },
  });

  async function seed(orgId: string, status: number, n: string) {
    const [c] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Client" })
      .returning();
    const [inv] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId: c.id,
        contactName: "Client",
        invoiceNumber: n,
        issueDate: "2026-04-01",
        status,
        subtotal: "100.00",
        taxAmount: "24.00",
        total: "124.00",
        balance: "124.00",
      })
      .returning();
    return inv.id;
  }

  const row = async (id: string) =>
    (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

  beforeAll(async () => {
    ({ db, teardown } = await createTestDb());
    dbHolder.current = db;
    const [a, b] = await db
      .insert(organisations)
      .values([
        { name: "A", slug: "a-mp" },
        { name: "B", slug: "b-mp" },
      ])
      .returning();
    orgA = a.id;
    orgB = b.id;
  }, 60_000);
  afterAll(async () => {
    await teardown();
  });

  it("marks it paid, sets the balance to zero and takes it out of outstanding", async () => {
    getSessionMock.mockResolvedValue(session(orgA));
    const id = await seed(orgA, INVOICE_STATUS.PUBLISHED, "MP-1");
    expect((await getOutstanding(orgA, db as never)).total).toBe(124);

    const result = await markAsPaid(id);
    expect(result.success).toBe(true);
    const r = await row(id);
    expect(r.status).toBe(INVOICE_STATUS.PAID);
    expect(r.amountPaid).toBe("124.00");
    expect(r.balance).toBe("0.00");
    expect((await getOutstanding(orgA, db as never)).total).toBe(0);
  });

  it("still refuses a draft and a cancelled invoice", async () => {
    getSessionMock.mockResolvedValue(session(orgA));
    for (const status of [INVOICE_STATUS.DRAFT, INVOICE_STATUS.CANCELLED]) {
      const id = await seed(orgA, status, `MP-S${status}`);
      const result = await markAsPaid(id);
      expect(result.success).toBe(false);
      expect((await row(id)).status).toBe(status);
    }
  });

  it("does not reach another organisation's published invoice", async () => {
    const id = await seed(orgB, INVOICE_STATUS.PUBLISHED, "MP-B");
    getSessionMock.mockResolvedValue(session(orgA));
    const result = await markAsPaid(id);
    expect(result.success).toBe(false);
    expect((await row(id)).status).toBe(INVOICE_STATUS.PUBLISHED);
    expect((await row(id)).balance).toBe("124.00");
  });
});
