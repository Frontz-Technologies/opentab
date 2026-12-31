import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// The rate lookup is an outside call: here USD is worth 0.92 EUR, GBP has no rate.
const { getFxRate, held } = vi.hoisted(() => ({
  getFxRate: vi.fn(),
  held: { db: undefined as unknown },
}));
vi.mock("@/lib/fx", () => ({
  columnRate: (r: number) => r.toFixed(8),
  getFxRate,
  isCurrencySupported: (c: string) => ["EUR", "USD", "GBP"].includes(c),
}));
// `prepare` reads in its own short scope; the test database stands in for the pool.
vi.mock("@/lib/tenancy", async (original) => {
  const { sql } = await import("drizzle-orm");
  return {
    ...(await original<typeof import("@/lib/tenancy")>()),
    inOrg: (id: { orgId: string }, fn: (tx: unknown) => Promise<unknown>) =>
      (
        held.db as {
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

import { eq } from "drizzle-orm";
import {
  asRole,
  resetRole,
  type TestDatabase,
  testOrg,
} from "@opentab/db/test-utils";
import {
  contacts,
  fiscalPeriods,
  organisations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { KINDS, recordPayment } from "@/lib/books";
import { createExecutor, defineRegistry } from "@/lib/capabilities";
import {
  documentArea,
  documentKindCapabilities,
} from "@/lib/capabilities/areas/documents/factory";
import { paymentCapabilities } from "@/lib/capabilities/areas/documents/payments";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

const OTHER = "22222222-2222-4222-8222-222222222222";
const spec = {
  surfaces: ["web", "agent", "mcp"] as ("web" | "agent" | "mcp")[],
};
const caps = [
  ...KINDS.flatMap((k) => documentKindCapabilities(k, spec)),
  ...paymentCapabilities(spec),
];
const execute = createExecutor(defineRegistry(documentArea.entities, caps));

let db: Db;
let teardown: () => Promise<void>;
let contactA: string;
let contactB: string;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db.insert(organisations).values(
    testOrg({
      id: OTHER,
      name: "Other",
      slug: "other",
      defaultCurrency: "EUR",
    }),
  );
  const rows = await db
    .insert(contacts)
    .values([
      { orgId: ORG, displayName: "Client A" },
      { orgId: OTHER, displayName: "Client B" },
    ])
    .returning();
  [contactA, contactB] = rows.map((r) => r.id);
});
afterAll(() => teardown());
beforeEach(() => {
  getFxRate.mockImplementation(async (_d: Date, from: string) =>
    from === "USD"
      ? {
          kind: "Hit",
          value: { rate: 0.92, effectiveDate: new Date(), source: "test" },
        }
      : { kind: "NoRateAvailable" },
  );
  return asRole(db as unknown as TestDatabase, "opentab_app");
});
afterEach(() => resetRole(db as unknown as TestDatabase));

async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
  await resetRole(db as unknown as TestDatabase);
  try {
    return await fn();
  } finally {
    await asRole(db as unknown as TestDatabase, "opentab_app");
  }
}

type Out = Record<string, any>;
const ctx = (org = ORG) => {
  const c = ctxFor(db);
  return { ...c, principal: { ...c.principal, orgId: org } };
};
const run = (name: string, input: unknown, org = ORG, dryRun = false) =>
  execute(name as never, input as never, ctx(org), { dryRun });
async function ok(name: string, input: unknown, org = ORG): Promise<Out> {
  const r = await run(name, input, org);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return (r as unknown as { data: Out }).data;
}
async function refusal(name: string, input: unknown, org = ORG) {
  const r = await run(name, input, org);
  expect(r.ok, name).toBe(false);
  return (
    r as unknown as {
      error: {
        code: string;
        message: string;
        issues?: { path: string; message: string }[];
        nextActions?: string[];
      };
    }
  ).error;
}
const reason = (e: { issues?: { path: string; message: string }[] }) =>
  e.issues?.find((i) => i.path === "reason")?.message;
const remaining = (e: { issues?: { path: string; message: string }[] }) =>
  e.issues?.find((i) => i.path === "remaining")?.message;

// 100.00 net at 24% VAT: payable 124.00.
const line = {
  name: "Work",
  quantity: "1",
  unitPrice: "100",
  taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
};
const base = { issueDate: "2026-03-10", currencyCode: "EUR", lines: [line] };

async function invoice(over: object = {}, org = ORG, who = contactA) {
  const made = await ok(
    "create_invoice",
    { ...base, contactId: who, ...over },
    org,
  );
  return ok("issue_invoice", { id: made.id }, org);
}
const bill = (over: object = {}) =>
  ok("create_bill", { ...base, counterpartyName: "Supplier", ...over });
const pay = (id: string, over: object = {}) => ({
  id,
  paidOn: "2026-03-11",
  amount: "50.00",
  ...over,
});

describe("record_payment: the figures", () => {
  it("applies 50.00 then 74.00 of 124.00 and refuses 74.01 with what remains", async () => {
    const inv = await invoice();
    const first = await ok("record_payment_invoice", pay(inv.id));
    expect(first).toMatchObject({
      paymentId: expect.any(String),
      notice: null,
      openBalance: "74.00",
      paymentState: "partly_paid",
    });
    expect(first.totals.paidTotal).toBe("50.00");

    const over = await refusal(
      "record_payment_invoice",
      pay(inv.id, { amount: "74.01" }),
    );
    expect(over.code).toBe("invalid_state");
    expect(reason(over)).toBe("exceeds_open_balance");
    expect(remaining(over)).toBe("74.00");

    const last = await ok(
      "record_payment_invoice",
      pay(inv.id, { amount: "74.00" }),
    );
    expect(last).toMatchObject({ openBalance: "0.00", paymentState: "paid" });
    expect(last.allowedActions).not.toContain("record_payment");
  });

  it("pays a bill out and an invoice in", async () => {
    const b = await bill();
    const paid = await ok("record_payment_bill", pay(b.id, { amount: "124" }));
    expect(paid.paymentState).toBe("paid");
    const inv = await invoice();
    const [i, o] = await Promise.all([
      ok("record_payment_invoice", pay(inv.id)),
      ok("get_payment", { id: paid.paymentId }),
    ]);
    expect(o.direction).toBe("out");
    expect((await ok("get_payment", { id: i.paymentId })).direction).toBe("in");
  });

  it("books refuses a payment out on an invoice and a payment in on a bill", async () => {
    const inv = await invoice();
    const b = await bill();
    for (const [direction, documentId] of [
      ["out", inv.id],
      ["in", b.id],
    ] as const) {
      await expect(
        asOwner(() =>
          recordPayment(db, {
            orgId: ORG,
            direction,
            paidOn: "2026-03-11",
            amount: "10.00",
            currencyCode: "EUR",
            allocations: [{ documentId, amount: "10.00" }],
          }),
        ),
        direction,
      ).rejects.toMatchObject({ code: "direction_mismatch" });
    }
  });

  it("refuses a draft and a document that is not payable, and writes nothing", async () => {
    const draft = await ok("create_invoice", { ...base, contactId: contactA });
    const e = await refusal("record_payment_invoice", pay(draft.id));
    expect(reason(e)).toBe("not_payable");
    expect((await ok("get_invoice", { id: draft.id })).totals.paidTotal).toBe(
      "0.00",
    );
  });

  it("notes a payer other than the document's contact", async () => {
    const inv = await invoice();
    const [other] = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Payer" })
        .returning(),
    );
    const r = await ok(
      "record_payment_invoice",
      pay(inv.id, { contactId: other.id }),
    );
    expect(r.notice).toBe("payer_differs");
    const same = await ok(
      "record_payment_invoice",
      pay(inv.id, { contactId: contactA }),
    );
    expect(same.notice).toBeNull();
  });
});

describe("record_payment: amount, rate and date", () => {
  it.each([
    ["zero", "0"],
    ["zero with decimals", "0.00"],
    ["negative", "-5.00"],
    ["empty", ""],
    ["null", null],
    ["false", false],
    ["a list", []],
    ["three decimals", "10.005"],
  ])("refuses an amount that is %s", async (_label, amount) => {
    const inv = await invoice();
    const e = await refusal("record_payment_invoice", pay(inv.id, { amount }));
    expect(e.code).toBe("invalid_input");
    expect((await ok("get_invoice", { id: inv.id })).totals.paidTotal).toBe(
      "0.00",
    );
  });

  it("a missing amount is refused", async () => {
    const inv = await invoice();
    const { amount: _amount, ...none } = pay(inv.id);
    expect((await refusal("record_payment_invoice", none)).code).toBe(
      "invalid_input",
    );
  });

  it("a foreign payment needs its own rate: missing, null and empty are refused, the document's rate is never taken", async () => {
    const usd = await invoice({ currencyCode: "USD" });
    // 100.00 USD at 0.92 EUR: the document is 124.00 USD.
    expect(usd.totals.payableTotal).toBe("124.00");
    const missing = await refusal("record_payment_invoice", pay(usd.id));
    expect(missing.code).toBe("invalid_input");
    expect(reason(missing)).toBe("exchange_rate_required");
    for (const exchangeRate of [null, "", "0", "-1"]) {
      const e = await refusal(
        "record_payment_invoice",
        pay(usd.id, { exchangeRate }),
      );
      expect(e.code, String(exchangeRate)).toBe("invalid_input");
    }
    expect((await ok("get_invoice", { id: usd.id })).totals.paidTotal).toBe(
      "0.00",
    );
    const paid = await ok(
      "record_payment_invoice",
      pay(usd.id, { exchangeRate: "0.90" }),
    );
    const stored = await asOwner(() =>
      db.select().from(payments).where(eq(payments.id, paid.paymentId)),
    );
    expect(stored[0].exchangeRate).toBe("0.90000000");
    expect(stored[0].currencyCode).toBe("USD");
  });

  it("books itself refuses a foreign rate that is empty, zero or no number", async () => {
    const usd = await invoice({ currencyCode: "USD" });
    for (const exchangeRate of ["", "0", "0.00", "abc", "-1"]) {
      await expect(
        asOwner(() =>
          recordPayment(db, {
            orgId: ORG,
            direction: "in",
            paidOn: "2026-03-11",
            amount: "10.00",
            currencyCode: "USD",
            exchangeRate,
            allocations: [{ documentId: usd.id, amount: "10.00" }],
          }),
        ),
        exchangeRate,
      ).rejects.toMatchObject({ code: "exchange_rate_required" });
    }
  });

  it("the own currency has rate 1: another one is refused, 1 and none pass", async () => {
    const inv = await invoice();
    const bad = await refusal(
      "record_payment_invoice",
      pay(inv.id, { exchangeRate: "0.5" }),
    );
    expect(reason(bad)).toBe("exchange_rate_invalid");
    await ok("record_payment_invoice", pay(inv.id, { exchangeRate: "1" }));
    const none = await ok("record_payment_invoice", pay(inv.id));
    const stored = await asOwner(() =>
      db.select().from(payments).where(eq(payments.id, none.paymentId)),
    );
    expect(stored[0].exchangeRate).toBe("1.00000000");
  });

  it("the date is a real day and not in a closed period", async () => {
    const inv = await invoice();
    for (const paidOn of ["2026-02-30", "11/03/2026", "", null]) {
      expect(
        (await refusal("record_payment_invoice", pay(inv.id, { paidOn }))).code,
        String(paidOn),
      ).toBe("invalid_input");
    }
    await asOwner(() =>
      db.insert(fiscalPeriods).values({
        orgId: ORG,
        startsOn: "2025-01-01",
        endsOn: "2025-12-31",
        closedAt: new Date(),
      }),
    );
    const closed = await refusal(
      "record_payment_invoice",
      pay(inv.id, { paidOn: "2025-06-01" }),
    );
    expect(closed).toMatchObject({ code: "invalid_state" });
    expect(reason(closed)).toBe("period_closed");
    expect((await ok("get_invoice", { id: inv.id })).totals.paidTotal).toBe(
      "0.00",
    );
  });

  it("a dry run changes nothing", async () => {
    const inv = await invoice();
    const r = await run("record_payment_invoice", pay(inv.id), ORG, true);
    expect(r.ok).toBe(true);
    expect((await ok("get_invoice", { id: inv.id })).totals.paidTotal).toBe(
      "0.00",
    );
    expect((await ok("search_payments", { documentId: inv.id })).total).toBe(0);
  });
});

describe("void_payment, get_payment, search_payments", () => {
  /** One payment of 100.00 over two invoices: 60.00 and 40.00. */
  async function shared() {
    const a = await invoice();
    const b = await invoice();
    const { paymentId } = await asOwner(() =>
      recordPayment(db, {
        orgId: ORG,
        direction: "in",
        paidOn: "2026-03-12",
        amount: "100.00",
        currencyCode: "EUR",
        allocations: [
          { documentId: a.id, amount: "60.00" },
          { documentId: b.id, amount: "40.00" },
        ],
      }),
    );
    return { a, b, paymentId };
  }

  it("shows a payment over two documents with both shares", async () => {
    const { a, b, paymentId } = await shared();
    const got = await ok("get_payment", { id: paymentId });
    expect(got).toMatchObject({
      amount: "100.00",
      unallocated: "0.00",
      voidedAt: null,
    });
    expect(
      got.allocations.map((s: Out) => [s.documentId, s.kind, s.amount]).sort(),
    ).toEqual(
      [
        [a.id, "invoice", "60.00"],
        [b.id, "invoice", "40.00"],
      ].sort(),
    );
    const found = await ok("search_payments", { documentId: b.id });
    expect(found.total).toBe(1);
    expect(found.items[0].allocations).toHaveLength(2);
  });

  it("voiding opens every document it paid, once", async () => {
    const { a, b, paymentId } = await shared();
    expect((await ok("get_invoice", { id: a.id })).openBalance).toBe("64.00");
    expect((await ok("get_invoice", { id: b.id })).openBalance).toBe("84.00");
    const voided = await ok("void_payment", { id: paymentId });
    expect(voided.voidedAt).toEqual(expect.any(String));
    for (const id of [a.id, b.id]) {
      expect(await ok("get_invoice", { id })).toMatchObject({
        openBalance: "124.00",
        paymentState: "unpaid",
      });
    }
    const again = await refusal("void_payment", { id: paymentId });
    expect(again.code).toBe("invalid_state");
    expect(reason(again)).toBe("payment_voided");
    // The second call did not take 60.00 back a second time.
    expect((await ok("get_invoice", { id: a.id })).totals.paidTotal).toBe(
      "0.00",
    );
  });

  it("a paid document names void_payment, and voiding the payment lets it be voided", async () => {
    const inv = await invoice();
    const paid = await ok(
      "record_payment_invoice",
      pay(inv.id, { amount: "124.00" }),
    );
    const e = await refusal("void_invoice", { id: inv.id });
    expect(e.nextActions).toContain("void_payment");
    await ok("void_payment", { id: paid.paymentId });
    expect((await ok("void_invoice", { id: inv.id })).status).toBe("void");
  });

  it("refuses to void in a closed period and keeps the payment", async () => {
    const inv = await invoice({ issueDate: "2024-03-10" });
    const paid = await ok(
      "record_payment_invoice",
      pay(inv.id, { paidOn: "2024-03-11" }),
    );
    await asOwner(() =>
      db.insert(fiscalPeriods).values({
        orgId: ORG,
        startsOn: "2024-01-01",
        endsOn: "2024-12-31",
        closedAt: new Date(),
      }),
    );
    expect(reason(await refusal("void_payment", { id: paid.paymentId }))).toBe(
      "period_closed",
    );
    expect(
      (await ok("get_payment", { id: paid.paymentId })).voidedAt,
    ).toBeNull();
  });

  it("search filters by direction, status, contact and dates, and counts the whole filter", async () => {
    const inv = await invoice({}, ORG);
    const b = await bill();
    const p1 = await ok(
      "record_payment_invoice",
      pay(inv.id, { paidOn: "2026-04-01", amount: "10.00" }),
    );
    const p2 = await ok(
      "record_payment_invoice",
      pay(inv.id, {
        paidOn: "2026-04-05",
        amount: "20.00",
        contactId: contactA,
      }),
    );
    const p3 = await ok(
      "record_payment_bill",
      pay(b.id, { paidOn: "2026-04-09", amount: "30.00" }),
    );
    await ok("void_payment", { id: p1.paymentId });
    const ids = async (input: object) => {
      const r = await ok("search_payments", input);
      return [r.items.map((i: Out) => i.id), r.total] as const;
    };
    expect(await ids({ documentId: inv.id, status: "void" })).toEqual([
      [p1.paymentId],
      1,
    ]);
    expect(await ids({ documentId: inv.id, status: "active" })).toEqual([
      [p2.paymentId],
      1,
    ]);
    expect(
      await ids({
        direction: "out",
        paidFrom: "2026-04-01",
        paidTo: "2026-04-30",
      }),
    ).toEqual([[p3.paymentId], 1]);
    // The payer defaults to the contact of the document: p1 and p2 are both its.
    expect(await ids({ documentId: inv.id, contactId: contactA })).toEqual([
      [p2.paymentId, p1.paymentId],
      2,
    ]);
    expect(await ids({ paidFrom: "2026-04-05", paidTo: "2026-04-05" })).toEqual(
      [[p2.paymentId], 1],
    );
    // Newest first; the total is the whole filter, not the page.
    const page = await ok("search_payments", {
      paidFrom: "2026-04-01",
      paidTo: "2026-04-30",
      limit: 1,
    });
    expect(page.items.map((i: Out) => i.id)).toEqual([p3.paymentId]);
    expect(page.total).toBe(3);
    const next = await ok("search_payments", {
      paidFrom: "2026-04-01",
      paidTo: "2026-04-30",
      limit: 1,
      offset: 1,
    });
    expect(next.items.map((i: Out) => i.id)).toEqual([p2.paymentId]);
  });

  it.each([
    [{ foo: 1 }],
    [{ limit: 51 }],
    [{ limit: 0 }],
    [{ status: "gone" }],
    [{ direction: "sideways" }],
    [{ paidFrom: "2026-13-01" }],
    [{ documentId: "abc" }],
    [{ offset: -1 }],
    [{ paidFrom: "2026-05-01", paidTo: "2026-04-01" }],
  ])("search refuses %j", async (input) => {
    expect((await refusal("search_payments", input)).code).toBe(
      "invalid_input",
    );
  });
});

describe("another organisation sees nothing and changes nothing", () => {
  it("get, void, search and record by id are not_found, and the other side stays as it was", async () => {
    const theirs = await invoice({}, OTHER, contactB);
    const paid = await ok("record_payment_invoice", pay(theirs.id), OTHER);
    const mine = await invoice();
    // Always runs: the other organisation's payment is invisible and untouched.
    expect((await refusal("get_payment", { id: paid.paymentId })).code).toBe(
      "not_found",
    );
    expect((await refusal("void_payment", { id: paid.paymentId })).code).toBe(
      "not_found",
    );
    expect((await refusal("record_payment_invoice", pay(theirs.id))).code).toBe(
      "not_found",
    );
    expect((await ok("search_payments", {})).items).not.toContainEqual(
      expect.objectContaining({ id: paid.paymentId }),
    );
    expect((await ok("search_payments", { documentId: theirs.id })).total).toBe(
      0,
    );
    expect(
      (await ok("get_payment", { id: paid.paymentId }, OTHER)).voidedAt,
    ).toBeNull();
    expect(
      (await ok("get_invoice", { id: theirs.id }, OTHER)).totals.paidTotal,
    ).toBe("50.00");
    // A payer of another organisation is refused, not stored.
    const payer = await refusal(
      "record_payment_invoice",
      pay(mine.id, { contactId: contactB }),
    );
    expect(["not_found", "invalid_input"]).toContain(payer.code);
    expect(JSON.stringify(payer)).not.toMatch(/violates|constraint|select /i);
    expect((await ok("get_invoice", { id: mine.id })).totals.paidTotal).toBe(
      "0.00",
    );
  });
});

describe("K-14 the accountant reads and never writes, over every name", () => {
  it("is refused on every write and let through on every read", async () => {
    expect(caps).toHaveLength(64);
    expect(documentArea.capabilities).toHaveLength(64);
    for (const name of [
      "record_payment_invoice",
      "record_payment_debit_note",
      "record_payment_bill",
      "search_payments",
      "get_payment",
      "void_payment",
    ]) {
      expect(caps.map((c) => c.name)).toContain(name);
    }
    for (const c of caps) {
      const r = await execute(
        c.name as never,
        {} as never,
        {
          ...ctxFor(db, { role: "accountant" }),
        } as never,
      );
      const code = r.ok ? null : r.error.code;
      expect(code === "forbidden", c.name).toBe(c.effect === "write");
    }
  });
});

describe("AB-4 a payment's texts come back as sent", () => {
  it("keeps the reference and 2,000 characters of notes unchanged on get and search", async () => {
    const reference = "Müller (Germany) [A] <x>";
    const notes = "n".repeat(2000);
    const mine = await invoice();
    const paid = await ok(
      "record_payment_invoice",
      pay(mine.id, { reference, notes }),
    );
    for (const p of [
      await ok("get_payment", { id: paid.paymentId }),
      (await ok("search_payments", { documentId: mine.id })).items[0],
    ]) {
      expect(p.reference).toBe(reference);
      expect(p.notes).toBe(notes);
    }
    // Always runs: the other organisation cannot read them.
    expect(
      (await refusal("get_payment", { id: paid.paymentId }, OTHER)).code,
    ).toBe("not_found");
  });
});

describe("AB-6 record_payment and get_payment details", () => {
  it("takes null for contactId, reference and notes like an empty text", async () => {
    const a = await invoice();
    const b = await invoice();
    const withNull = await ok(
      "record_payment_invoice",
      pay(a.id, { contactId: null, reference: null, notes: null }),
    );
    const withEmpty = await ok(
      "record_payment_invoice",
      pay(b.id, { reference: "", notes: "" }),
    );
    for (const r of [withNull, withEmpty]) {
      const p = await ok("get_payment", { id: r.paymentId });
      expect([p.reference, p.notes, p.contactId]).toEqual([
        null,
        null,
        contactA,
      ]);
    }
    expect(
      (await refusal("get_payment", { id: withNull.paymentId }, OTHER)).code,
    ).toBe("not_found");
  });

  it("notes payer_differs only when the document has a contact", async () => {
    const supplierOnly = await bill();
    const paid = await ok(
      "record_payment_bill",
      pay(supplierOnly.id, { contactId: contactA }),
    );
    expect(paid.notice).toBeNull();
    // A payer other than the invoice's own contact is still noted.
    const sale = await invoice();
    const other = await asOwner(() =>
      db
        .insert(contacts)
        .values({ orgId: ORG, displayName: "Other payer" })
        .returning(),
    );
    expect(
      (
        await ok(
          "record_payment_invoice",
          pay(sale.id, { contactId: other[0].id }),
        )
      ).notice,
    ).toBe("payer_differs");
    expect(
      (await refusal("get_payment", { id: paid.paymentId }, OTHER)).code,
    ).toBe("not_found");
  });

  it("says Payment not found for a missing payment, Document not found for a document", async () => {
    const missing = "33333333-3333-4333-8333-333333333333";
    const theirs = await invoice({}, OTHER, contactB);
    const paid = await ok("record_payment_invoice", pay(theirs.id), OTHER);
    for (const id of [missing, paid.paymentId]) {
      for (const name of ["get_payment", "void_payment"]) {
        expect((await refusal(name, { id })).message).toBe("Payment not found");
      }
    }
    expect(
      (await refusal("record_payment_invoice", pay(missing))).message,
    ).toBe("Document not found");
  });

  it("filters by organisation itself, also for a role that skips row security", async () => {
    const theirs = await invoice({}, OTHER, contactB);
    const paid = await ok("record_payment_invoice", pay(theirs.id), OTHER);
    const mine = await invoice();
    await ok("record_payment_invoice", pay(mine.id));
    const [got, found] = await asOwner(() =>
      Promise.all([
        run("get_payment", { id: paid.paymentId }),
        run("search_payments", {}),
      ]),
    );
    expect(got.ok).toBe(false);
    expect(
      (found as unknown as { data: { items: Out[] } }).data.items.map(
        (p) => p.id,
      ),
    ).not.toContain(paid.paymentId);
    expect((found as unknown as { data: { total: number } }).data.total).toBe(
      (await ok("search_payments", {})).total,
    );
    // Always runs: the other organisation still has its payment.
    expect((await ok("get_payment", { id: paid.paymentId }, OTHER)).id).toBe(
      paid.paymentId,
    );
  });
});
