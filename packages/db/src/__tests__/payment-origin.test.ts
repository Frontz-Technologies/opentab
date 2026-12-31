import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { documents, organisations, payments } from "../schema";
import { createTestDb, type TestDatabase, testOrg } from "../test-utils";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await newOrg();
  other = await newOrg();
});
afterAll(async () => {
  await teardown();
});

async function newOrg() {
  const id = randomUUID();
  await db
    .insert(organisations)
    .values(
      testOrg({ id, name: "Org", slug: `o-${id}`, defaultCurrency: "EUR" }),
    );
  return id;
}

async function newBill(orgId = org) {
  const [doc] = await db
    .insert(documents)
    .values({
      orgId,
      kind: "bill",
      direction: "purchase",
      typeCode: "380",
      origin: "manual",
      issuer: "external",
      status: "booked",
      counterpartyName: "Supplier",
      issueDate: "2026-12-14",
      currencyCode: "EUR",
      exchangeRate: "1",
      amountsMode: "computed",
    })
    .returning({ id: documents.id });
  return doc.id;
}

type Row = typeof payments.$inferInsert;
const pay = (over: Partial<Row> & { origin: string }, orgId = org) =>
  db.insert(payments).values({
    orgId,
    direction: "out",
    paidOn: "2026-12-14",
    amount: "124.00",
    currencyCode: "EUR",
    exchangeRate: "1",
    ...over,
  });
/** The name of the constraint the insert broke. */
const broken = async (insert: PromiseLike<unknown>) => {
  const e = await Promise.resolve(insert).then(
    () => undefined,
    (error: unknown) => error as { cause?: { constraint?: string } },
  );
  return e?.cause?.constraint;
};

describe("the origin of a payment", () => {
  it("is manual, record or file", async () => {
    const autoDocumentId = await newBill();
    expect(await broken(pay({ origin: "typed", autoDocumentId }))).toBe(
      "payment_origin_valid",
    );
  });

  it("names a document exactly when the payment is automatic", async () => {
    const id = await newBill();
    expect(await broken(pay({ origin: "manual", autoDocumentId: id }))).toBe(
      "payment_auto_document",
    );
    expect(await broken(pay({ origin: "record" }))).toBe(
      "payment_auto_document",
    );
  });

  it("has a proof exactly when it was read in a file", async () => {
    const autoDocumentId = await newBill();
    for (const row of [
      { origin: "file", autoDocumentId },
      { origin: "record", autoDocumentId, proof: "PAID" },
      { origin: "file", autoDocumentId, proof: "   " },
    ]) {
      expect(await broken(pay(row))).toBe("payment_proof");
    }
  });

  it("allows one automatic payment of a document, a void one counted", async () => {
    const autoDocumentId = await newBill();
    await pay({ origin: "record", autoDocumentId });
    await db
      .update(payments)
      .set({ voidedAt: new Date() })
      .where(eq(payments.autoDocumentId, autoDocumentId));
    expect(
      await broken(pay({ origin: "file", proof: "PAID", autoDocumentId })),
    ).toBe("payment_auto_document_idx");
  });

  it("leaves manual payments as many as there are", async () => {
    await pay({ origin: "manual" });
    await expect(pay({ origin: "manual" })).resolves.toBeDefined();
  });

  it("refuses another organisation's document", async () => {
    const autoDocumentId = await newBill(other);
    expect(await broken(pay({ origin: "record", autoDocumentId }))).toBe(
      "payment_auto_document_fk",
    );
  });

  it("goes with its organisation", async () => {
    const gone = await newOrg();
    await pay({ origin: "record", autoDocumentId: await newBill(gone) }, gone);
    await db.delete(organisations).where(eq(organisations.id, gone));
    expect(
      await db.select().from(payments).where(eq(payments.orgId, gone)),
    ).toEqual([]);
  });
});
