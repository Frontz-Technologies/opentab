import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  contacts,
  organisations,
  quotes,
  quoteItems,
  QUOTE_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { getRevenue, getOutstanding, getVatPosition } from "@/lib/reports";
import { convertToInvoice } from "@/app/(app)/quotes/actions";
import { createDocument } from "./books/writer-fixtures";
import { ctxFor, ORG, setupDb } from "./helpers/capability-fixtures";
import { setSharedDb } from "./helpers/shared-db-mock";

const h = vi.hoisted(() => ({ db: undefined as unknown }));
const { getSessionMock } = vi.hoisted(() => ({ getSessionMock: vi.fn() }));

// The connection mocks only: the test database stands in for the pool, and the
// tenant scope runs on it. Nothing else is mocked — the capabilities, the
// books and the reports are the real ones.
vi.mock("@/lib/db", async () =>
  (await import("./helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        h.db as {
          transaction: (f: (t: never) => Promise<unknown>) => Promise<unknown>;
        }
      ).transaction(async (tx: never) => {
        await (tx as { execute: (q: unknown) => Promise<unknown> }).execute(
          sql`select set_config('app.org_id', ${id.orgId}, true)`,
        );
        return fn(tx);
      }),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The quote action reads the session; the day itself runs on ctxFor.
vi.mock("@/lib/session", () => ({ getSession: getSessionMock }));

let db: Db;
let teardown: () => Promise<void>;
let ctx: ReturnType<typeof ctxFor>;
let contactId: string;
let inv1 = "";
let pay1 = "";
let cn1 = "";
let inv2 = "";
let inv3 = "";

const START = new Date("2026-12-01T00:00:00Z");
const END = new Date("2026-12-31T00:00:00Z");
const TODAY = "2026-12-30";

type DocView = {
  id: string;
  number: string | null;
  totals: { payableTotal: string };
  paymentState: string | null;
  paymentId?: string;
};

async function figures() {
  const [revenue, vat, outstanding] = await Promise.all([
    getRevenue(ORG, START, END, db),
    getVatPosition(ORG, START, END, new Map(), db),
    getOutstanding(ORG, db, { today: TODAY }),
  ]);
  return {
    revenue: revenue.total.toFixed(2),
    vat: vat.totalOutput.toFixed(2),
    open: outstanding.total.toFixed(2),
  };
}

async function run(name: Parameters<typeof execute>[0], input: unknown) {
  const result = await execute(name, input, ctx);
  if (!result.ok) {
    throw new Error(
      `${String(name)} was refused: ${JSON.stringify(result.error)}`,
    );
  }
  return result.data as DocView;
}

const vat24 = { taxType: "vat", categoryCode: "S", rate: "24" } as const;
const line = (quantity: string, unitPrice: string) => ({
  name: "Work",
  quantity,
  unitPrice,
  taxes: [vat24],
});

// Vitest 5 has no `describe.sequential`; tests in one file run in order anyway.
describe("a day in the books", () => {
  beforeAll(async () => {
    const setup = await setupDb();
    db = setup.db;
    teardown = setup.teardown;
    h.db = db;
    setSharedDb(db);
    ctx = ctxFor(db);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));

    // A second organisation, seeded first, with one issued invoice of 999.00:
    // no figure of the day may ever show it.
    const otherOrg = randomUUID();
    await db.insert(organisations).values({
      id: otherOrg,
      name: "Other",
      slug: `other-${otherOrg}`,
      defaultCurrency: "EUR",
    });
    await createDocument(db as never, otherOrg, "invoice", {
      payable: "999.00",
    });

    const [contact] = await db
      .insert(contacts)
      .values({ orgId: ORG, displayName: "Client A" })
      .returning({ id: contacts.id });
    contactId = contact.id;
  });

  afterAll(async () => {
    vi.useRealTimers();
    await teardown();
  });

  it("1. a draft invoice counts as nothing", async () => {
    const made = await run("create_invoice", {
      contactId,
      issueDate: TODAY,
      currencyCode: "EUR",
      lines: [line("2", "100.00")],
    });
    inv1 = made.id;
    expect(made.number).toBeNull();
    expect(made.totals.payableTotal).toBe("248.00");
    expect(await figures()).toEqual({
      revenue: "0.00",
      vat: "0.00",
      open: "0.00",
    });
  });

  it("2. issuing it gives INV-0001 and the day's first figures", async () => {
    const issued = await run("issue_invoice", { id: inv1 });
    expect(issued.number).toBe("INV-0001");
    expect(await figures()).toEqual({
      revenue: "200.00",
      vat: "48.00",
      open: "248.00",
    });
  });

  it("3. a 100.00 payment leaves 148.00 open", async () => {
    const paid = await run("record_payment_invoice", {
      id: inv1,
      paidOn: TODAY,
      amount: "100.00",
    });
    pay1 = paid.paymentId ?? "";
    expect(pay1).toBeTruthy();
    expect(await figures()).toEqual({
      revenue: "200.00",
      vat: "48.00",
      open: "148.00",
    });
  });

  it("4. voiding that payment opens the invoice again", async () => {
    const result = await execute("void_payment", { id: pay1 }, ctx);
    expect(result.ok).toBe(true);
    expect(await figures()).toEqual({
      revenue: "200.00",
      vat: "48.00",
      open: "248.00",
    });
  });

  it("5. paying 100.00 again leaves 148.00 open", async () => {
    await run("record_payment_invoice", {
      id: inv1,
      paidOn: TODAY,
      amount: "100.00",
    });
    expect(await figures()).toEqual({
      revenue: "200.00",
      vat: "48.00",
      open: "148.00",
    });
  });

  it("6. an issued credit note of 50.00 nets the day down", async () => {
    const made = await run("create_credit_note", {
      contactId,
      issueDate: TODAY,
      currencyCode: "EUR",
      reason: "return",
      credits: [{ documentId: inv1 }],
      lines: [line("1", "50.00")],
    });
    cn1 = made.id;
    const issued = await run("issue_credit_note", { id: cn1 });
    expect(issued.number).toBe("CN-0001");
    expect(await figures()).toEqual({
      revenue: "150.00",
      vat: "36.00",
      open: "86.00",
    });
  });

  it("7. an accepted quote converts and issues as INV-0002", async () => {
    const [quote] = await db
      .insert(quotes)
      .values({
        orgId: ORG,
        contactId,
        quoteNumber: "QTE-0001",
        status: QUOTE_STATUS.ACCEPTED,
        issueDate: "2026-12-01",
        currencyCode: "EUR",
        contactName: "Client A",
      })
      .returning({ id: quotes.id });
    await db.insert(quoteItems).values({
      quoteId: quote.id,
      sortOrder: 1,
      name: "Work",
      quantity: "2",
      unitPrice: "10.10",
      taxCategory: "standard",
      taxRate: "24.00",
      taxAmount: "4.85",
      lineTotal: "25.05",
    });
    getSessionMock.mockResolvedValue({
      user: { id: randomUUID(), email: "u@e.test", name: "User", locale: "en" },
      role: "owner",
      org: {
        id: ORG,
        name: "Org",
        slug: "org",
        countryCode: "GR",
        defaultCurrency: "EUR",
      },
    });
    const converted = await convertToInvoice(quote.id);
    expect(converted.success).toBe(true);
    inv2 = (converted as { invoiceId: string }).invoiceId;
    const issued = await run("issue_invoice", { id: inv2 });
    expect(issued.number).toBe("INV-0002");
    expect(await figures()).toEqual({
      revenue: "170.20",
      vat: "40.85",
      open: "111.05",
    });
  });

  it("8. another issued invoice of 100.00 raises the day", async () => {
    const made = await run("create_invoice", {
      contactId,
      issueDate: TODAY,
      currencyCode: "EUR",
      lines: [line("1", "100.00")],
    });
    inv3 = made.id;
    const issued = await run("issue_invoice", { id: inv3 });
    expect(issued.number).toBe("INV-0003");
    expect(await figures()).toEqual({
      revenue: "270.20",
      vat: "64.85",
      open: "235.05",
    });
  });

  it("9. cancelling INV-0003 drops it from every figure", async () => {
    await run("void_invoice", { id: inv3 });
    expect(await figures()).toEqual({
      revenue: "170.20",
      vat: "40.85",
      open: "111.05",
    });
  });

  it("INV-0001 with a payment and a credit note cannot be cancelled", async () => {
    const result = await execute("void_invoice", { id: inv1 }, ctx);
    expect(result.ok).toBe(false);
    expect(await figures()).toEqual({
      revenue: "170.20",
      vat: "40.85",
      open: "111.05",
    });
  });

  it("paying the last 86.00 settles INV-0001; a cent more is refused", async () => {
    const paid = await run("record_payment_invoice", {
      id: inv1,
      paidOn: TODAY,
      amount: "86.00",
    });
    expect(paid.paymentState).toBe("paid");
    expect(await figures()).toEqual({
      revenue: "170.20",
      vat: "40.85",
      open: "25.05",
    });
    const more = await execute(
      "record_payment_invoice",
      { id: inv1, paidOn: TODAY, amount: "0.01" },
      ctx,
    );
    expect(more.ok).toBe(false);
    expect(await figures()).toEqual({
      revenue: "170.20",
      vat: "40.85",
      open: "25.05",
    });
  });

  it("the old tables hold no row of this organisation", async () => {
    const result = (await db.execute(sql`
      select
        (select count(*) from invoice where org_id = ${ORG})::int as invoices,
        (select count(*) from invoice_item ii
          join invoice i on i.id = ii.invoice_id
          where i.org_id = ${ORG})::int as items,
        (select count(*) from credit_note where org_id = ${ORG})::int as notes,
        (select count(*) from credit_note_item ci
          join credit_note c on c.id = ci.credit_note_id
          where c.org_id = ${ORG})::int as note_items
    `)) as unknown;
    const rows = Array.isArray(result)
      ? result
      : ((result as { rows: unknown[] }).rows as unknown[]);
    expect(rows[0]).toMatchObject({
      invoices: 0,
      items: 0,
      notes: 0,
      note_items: 0,
    });
  });
});
