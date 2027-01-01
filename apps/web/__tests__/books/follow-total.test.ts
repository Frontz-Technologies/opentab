import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, paymentAllocations, payments } from "@opentab/db/schema";
import {
  createBill,
  createDocumentLink,
  creditedAmount,
  recordPayment,
  updateBill,
  type ContentInput,
  type NewDocument,
} from "@/lib/books";
import {
  asApp,
  closePeriod,
  createDocument,
  createOrg,
} from "./writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
});
afterAll(async () => {
  await teardown();
});

type Tx = Parameters<typeof createBill>[0];
const run = <T>(fn: (tx: Tx) => Promise<T>, orgId = org) =>
  asApp(db, orgId, fn);

/** One line at no tax, so the price is the total. */
const priced = (price: string): ContentInput => ({
  mode: "computed",
  lines: [{ name: "Rent", quantity: "1", unitPrice: price, taxes: [] }],
});

const header = (over: Partial<NewDocument> = {}, orgId = org) =>
  ({
    orgId,
    kind: "bill",
    origin: "integration",
    integration: "mydata",
    counterpartyName: "Acme",
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    content: priced("124.00"),
    ...over,
  }) as NewDocument;

async function autoBill(over: Partial<NewDocument> = {}, orgId = org) {
  const { id } = await run(
    (tx) =>
      createBill(tx, {
        document: header(over, orgId),
        paid: {
          origin: "record",
          today: new Date().toISOString().slice(0, 10),
        },
      }),
    orgId,
  );
  return id;
}

async function typedBill() {
  const { id } = await run((tx) =>
    createBill(tx, { document: header(), paidOn: "2026-12-14" }),
  );
  return id;
}

async function credit(billId: string, amount: string) {
  const id = await createDocument(db, org, "supplier_credit", {
    payable: amount,
    contactId: null,
    counterpartyName: "Acme",
  });
  await run((tx) =>
    createDocumentLink(tx, {
      orgId: org,
      fromDocumentId: id,
      toDocumentId: billId,
      type: "credits",
      amount,
    }),
  );
}

type Change = { from: string; to: string };

async function edit(
  id: string,
  input: Partial<Parameters<typeof updateBill>[1]>,
  orgId = org,
) {
  const changes: Change[] = [];
  await run(
    (tx) =>
      updateBill(tx, {
        orgId,
        documentId: id,
        paymentFollowed: (c) => changes.push(c),
        ...input,
      }),
    orgId,
  );
  return changes;
}
const total = (id: string, price: string) =>
  edit(id, { content: priced(price) });

async function state(id: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id));
  const rows = await db
    .select({ payment: payments, amount: paymentAllocations.amount })
    .from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(eq(paymentAllocations.documentId, id));
  return {
    doc,
    rows,
    paid: doc.paidTotal,
    total: doc.payableTotal,
    credited: await creditedAmount(db, doc.orgId, id),
  };
}
const only = async (id: string) => {
  const s = await state(id);
  expect(s.rows).toHaveLength(1);
  return { ...s, ...s.rows[0] };
};

describe("an automatic payment follows the total of its bill", () => {
  it.each([
    ["B64", "134.00"],
    ["B65", "114.00"],
  ])("%s: the total becomes %s and so does the payment", async (_, next) => {
    const id = await autoBill();
    const before = (await only(id)).payment.id;
    expect(await total(id, next)).toEqual([{ from: "124.00", to: next }]);
    const s = await only(id);
    expect(s.paid).toBe(next);
    expect(s.amount).toBe(next);
    expect(s.payment).toMatchObject({
      id: before,
      amount: next,
      origin: "record",
      paidOn: "2026-12-14",
      voidedAt: null,
    });
  });

  it("B66: a typed payment stays; a total below it is refused", async () => {
    const id = await typedBill();
    expect(await total(id, "134.00")).toEqual([]);
    expect(await only(id)).toMatchObject({
      paid: "124.00",
      total: "134.00",
      amount: "124.00",
    });
    const low = await typedBill();
    await expect(total(low, "114.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "124.00",
    });
    expect(await only(low)).toMatchObject({ total: "124.00" });
  });

  it("B67: a credit stays beside it, the payment grows by what was added", async () => {
    const id = await autoBill();
    await credit(id, "62.00");
    await total(id, "134.00");
    expect(await only(id)).toMatchObject({
      paid: "134.00",
      total: "134.00",
      amount: "134.00",
      credited: "62.00",
    });
  });

  it("B87: an edit of the category or a note leaves the payment alone", async () => {
    const id = await autoBill();
    const before = (await only(id)).payment;
    expect(await edit(id, { changes: { notes: "n" } })).toEqual([]);
    expect((await only(id)).payment).toEqual(before);
  });

  it("B88: a total under what was paid but over the credit lowers it", async () => {
    const id = await autoBill();
    await credit(id, "62.00");
    await total(id, "100.00");
    expect(await only(id)).toMatchObject({
      paid: "100.00",
      amount: "100.00",
      credited: "62.00",
    });
    await expect(total(id, "50.00")).rejects.toMatchObject({
      code: "total_below_committed",
      minimum: "62.00",
    });
    expect(await only(id)).toMatchObject({ total: "100.00", paid: "100.00" });
  });

  it("voids the payment when nothing is left to pay, and keeps it in the history", async () => {
    const gone = await autoBill();
    expect(await total(gone, "0.00")).toEqual([{ from: "124.00", to: "0.00" }]);
    const s = await only(gone);
    expect(s).toMatchObject({ paid: "0.00", total: "0.00", amount: "124.00" });
    expect(s.payment.voidedAt).not.toBeNull();
  });

  it("B89: refuses a corrected total when the month of the payment is closed", async () => {
    const orgId = await createOrg(db);
    const id = await autoBill({}, orgId);
    await edit(id, { changes: { issueDate: "2027-01-03" } }, orgId);
    await closePeriod(db, orgId, "2026-12-01", "2026-12-31");
    await expect(
      edit(id, { content: priced("134.00") }, orgId),
    ).rejects.toMatchObject({ name: "PeriodClosedError" });
    expect(await only(id)).toMatchObject({
      total: "124.00",
      paid: "124.00",
      amount: "124.00",
    });
  });

  it("B90: a corrected rate is the rate of the payment too", async () => {
    const id = await autoBill({
      currencyCode: "USD",
      exchangeRate: "0.92",
      content: priced("200.00"),
    });
    await edit(id, { changes: { exchangeRate: "0.95" } });
    const s = await only(id);
    expect(s.payment.amount).toBe("200.00");
    expect(Number(s.payment.exchangeRate)).toBe(0.95);
    expect(s.paid).toBe("200.00");
  });

  it("takes the payment back when a new rate comes with no paid date", async () => {
    const id = await autoBill({
      currencyCode: "USD",
      exchangeRate: "0.92",
      content: priced("200.00"),
    });
    const changes = await edit(id, {
      changes: { exchangeRate: "0.95" },
      paidOn: null,
    });
    expect(changes).toEqual([]);
    const s = await only(id);
    expect(s.paid).toBe("0.00");
    expect(s.payment.voidedAt).not.toBeNull();
    expect(Number(s.payment.exchangeRate)).toBe(0.92);
  });

  it("keeps the currency locked while the payment stands", async () => {
    const id = await autoBill();
    await expect(
      edit(id, { changes: { currencyCode: "USD", exchangeRate: "0.92" } }),
    ).rejects.toMatchObject({ code: "currency_locked" });
  });

  it("takes the payment's own date as not sent", async () => {
    const id = await autoBill();
    await edit(id, { content: priced("134.00"), paidOn: "2026-12-14" });
    expect(await only(id)).toMatchObject({ amount: "134.00" });
    expect((await only(id)).payment.origin).toBe("record");
  });

  it("D33: another date makes it a typed payment, null takes it back", async () => {
    const id = await autoBill();
    await edit(id, { paidOn: "2026-12-20" });
    const { rows } = await state(id);
    expect(
      rows.map((r) => [r.payment.origin, r.payment.voidedAt === null]).sort(),
    ).toEqual([
      ["manual", true],
      ["record", false],
    ]);
    await edit(id, { paidOn: null });
    const live = await db
      .select()
      .from(payments)
      .innerJoin(
        paymentAllocations,
        eq(paymentAllocations.paymentId, payments.id),
      )
      .where(
        and(eq(paymentAllocations.documentId, id), isNull(payments.voidedAt)),
      );
    expect(live).toEqual([]);
  });

  it("is not moved by a payment that is not automatic", async () => {
    const { id } = await run((tx) => createBill(tx, { document: header() }));
    await run((tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-12-16",
        amount: "24.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "24.00" }],
      }),
    );
    expect(await total(id, "134.00")).toEqual([]);
    expect(await only(id)).toMatchObject({ amount: "24.00" });
  });
});
