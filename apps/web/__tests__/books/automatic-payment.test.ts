import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  createTestDb,
  testOrg,
  type TestDatabase,
} from "@opentab/db/test-utils";
import { documents, organisations, payments } from "@opentab/db/schema";
import {
  createBill,
  PeriodClosedError,
  recordAutomaticPayment,
  recordPayment,
  voidPayment,
  type AutoProof,
  type NewDocument,
} from "@/lib/books";
import { companyToday } from "@/lib/inbox";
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

const run = <T>(fn: (tx: Parameters<typeof createBill>[0]) => Promise<T>) =>
  asApp(db, org, fn);
const TODAY = new Date().toISOString().slice(0, 10);
const RECORD = { origin: "record" as const, today: TODAY };

function billOf(
  over: Partial<NewDocument> = {},
  price = "100",
  rate = "24",
): NewDocument {
  return {
    orgId: org,
    kind: "bill",
    origin: "integration",
    integration: "mydata",
    counterpartyName: "Acme",
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    content: {
      mode: "computed",
      lines: [
        {
          name: "Rent",
          quantity: "1",
          unitPrice: price,
          taxes:
            rate === "0" ? [] : [{ taxType: "vat", categoryCode: "S", rate }],
        },
      ],
    },
    ...over,
  };
}
const make = (
  input: Partial<Parameters<typeof createBill>[1]> = {},
): ReturnType<typeof createBill> =>
  run((tx) => createBill(tx, { document: billOf(), ...input }));
const paymentsOf = (id: string) =>
  db.select().from(payments).where(eq(payments.autoDocumentId, id));
const rowOf = async (id: string) =>
  (
    await db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, org), eq(documents.id, id)))
  )[0];
const again = (documentId: string, paid: AutoProof = RECORD) =>
  run((tx) =>
    recordAutomaticPayment(tx, {
      orgId: org,
      documentId,
      paid: { ...paid, today: TODAY },
    }),
  );
const undo = async (id: string) => {
  const [p] = await paymentsOf(id);
  await run((tx) => voidPayment(tx, { orgId: org, paymentId: p.id }));
};

describe("a bill with proof of payment", () => {
  it("B51: is paid whole on its own date, marked as from the record", async () => {
    const { id } = await make({ paid: RECORD });
    expect((await rowOf(id)).paidTotal).toBe("124.00");
    expect(await paymentsOf(id)).toMatchObject([
      {
        amount: "124.00",
        paidOn: "2026-12-14",
        origin: "record",
        proof: null,
        direction: "out",
      },
    ]);
  });

  it("keeps the words of a file beside the payment", async () => {
    const proof = "CASH 130.00 CHANGE 6.00";
    const { id } = await make({
      paid: { origin: "file", proof, today: TODAY },
    });
    expect(await paymentsOf(id)).toMatchObject([
      { amount: "124.00", origin: "file", proof },
    ]);
  });

  it("B53: pays what is owed after withheld tax", async () => {
    const document = billOf({}, "1000");
    Object.assign(document.content.lines[0], {
      taxes: [
        { taxType: "vat", categoryCode: "S", rate: "24" },
        { taxType: "withholding", categoryCode: "1", rate: "20" },
      ],
    });
    const { id, totals } = await make({ document, paid: RECORD });
    expect(totals.payableTotal).toBe("1040.00");
    expect(await paymentsOf(id)).toMatchObject([{ amount: "1040.00" }]);
  });

  it("B73: pays in the currency and at the rate of the bill", async () => {
    const document = billOf(
      { currencyCode: "USD", exchangeRate: "0.92" },
      "200",
      "0",
    );
    const { id } = await make({ document, paid: RECORD });
    const [p] = await paymentsOf(id);
    expect(p).toMatchObject({ amount: "200.00", currencyCode: "USD" });
    expect(Number(p.exchangeRate)).toBe(0.92);
  });

  it("is never paid a second time by itself", async () => {
    const { id } = await make({ paid: RECORD });
    expect(await again(id)).toBeNull();
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("B60: stays unpaid once a person undid it", async () => {
    const { id } = await make({ paid: RECORD });
    await undo(id);
    expect(await again(id)).toBeNull();
    expect((await rowOf(id)).paidTotal).toBe("0.00");
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("answers a repeat with the bill, also after the undo, and pays nothing", async () => {
    const input = { paid: RECORD, importIdempotencyKey: "record:1" };
    const { id } = await make(input);
    await undo(id);
    await expect(make(input)).resolves.toMatchObject({ id, created: false });
    expect(await paymentsOf(id)).toHaveLength(1);
  });

  it("stays unpaid once a payment typed by hand was undone", async () => {
    const { id } = await make();
    const { paymentId } = await run((tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-12-15",
        amount: "124.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "124.00" }],
      }),
    );
    await run((tx) => voidPayment(tx, { orgId: org, paymentId }));
    expect(await again(id)).toBeNull();
    expect((await rowOf(id)).paidTotal).toBe("0.00");
  });

  it("B63: a second copy with proof adds no payment to an unpaid bill", async () => {
    const key = { importIdempotencyKey: "record:63" };
    const { id } = await make(key);
    await expect(make({ ...key, paid: RECORD })).resolves.toMatchObject({
      id,
      created: false,
    });
    expect(await paymentsOf(id)).toEqual([]);
    expect((await rowOf(id)).paidTotal).toBe("0.00");
  });

  it("is not for a supplier credit or a bill that has a payment", async () => {
    const credit = await createDocument(db, org, "supplier_credit");
    expect(await again(credit)).toBeNull();
    const { id } = await make();
    await run((tx) =>
      recordPayment(tx, {
        orgId: org,
        direction: "out",
        paidOn: "2026-12-15",
        amount: "50.00",
        currencyCode: "EUR",
        allocations: [{ documentId: id, amount: "50.00" }],
      }),
    );
    expect(await again(id)).toBeNull();
    expect((await rowOf(id)).paidTotal).toBe("50.00");
  });

  it("needs no supplier, and is paid on a date or by proof, not both", async () => {
    const document = billOf({ counterpartyName: undefined });
    await expect(make({ document, paid: RECORD })).resolves.toBeDefined();
    await expect(
      make({ paid: RECORD, paidOn: "2026-12-14" }),
    ).rejects.toMatchObject({ code: "invalid_date" });
  });

  it("B72: books nothing in a closed period", async () => {
    await closePeriod(db, org, "2025-12-01", "2025-12-31");
    const before = (await db.select().from(documents)).length;
    const document = billOf({ issueDate: "2025-12-14" });
    await expect(make({ document, paid: RECORD })).rejects.toBeInstanceOf(
      PeriodClosedError,
    );
    expect((await db.select().from(documents)).length).toBe(before);
  });
});

describe("the company's day decides what is in the future", () => {
  afterAll(() => {
    vi.useRealTimers();
  });

  it("pays a Greek bill dated tomorrow in UTC, not one dated the day after", async () => {
    const id = randomUUID();
    await db.insert(organisations).values(
      testOrg({
        id,
        name: "GR",
        slug: `o-${id}`,
        timeZone: "Europe/Athens",
      }),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-01T23:30:00Z"));
    const paidFor = async (issueDate: string) => {
      const bill = await asApp(db, id, async (tx) =>
        createBill(tx, {
          document: billOf({ orgId: id, issueDate }),
          paid: { origin: "record", today: await companyToday(tx, id) },
        }),
      );
      return paymentsOf(bill.id);
    };
    expect(await paidFor("2027-01-02")).toMatchObject([
      { paidOn: "2027-01-02" },
    ]);
    expect(await paidFor("2027-01-03")).toEqual([]);
  });
});
