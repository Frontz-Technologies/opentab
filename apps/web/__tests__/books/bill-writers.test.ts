import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, paymentAllocations, payments } from "@opentab/db/schema";
import {
  createBill,
  saveDocumentContent,
  updateBill,
  updateDocument,
  updateDocumentHeader,
  type ContentInput,
} from "@/lib/books";
import { asApp, createContact, createOrg } from "./writer-fixtures";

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
const run = <T>(fn: (tx: Tx) => Promise<T>) => asApp(db, org, fn);

const priced = (price: string): ContentInput => ({
  mode: "computed",
  lines: [{ name: "Rent", quantity: "1", unitPrice: price, taxes: [] }],
});

async function bill(
  extra: Pick<Parameters<typeof createBill>[1], "paidOn" | "paid"> = {},
) {
  const { id } = await run((tx) =>
    createBill(tx, {
      document: {
        orgId: org,
        kind: "bill",
        origin: "manual",
        counterpartyName: "Acme",
        issueDate: "2026-12-14",
        currencyCode: "EUR",
        content: priced("124.00"),
      },
      ...extra,
    }),
  );
  return id;
}

const stored = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

describe("the public writers and a bill", () => {
  it("refuse new lines, a rate, a currency and the tax flag", async () => {
    const id = await bill({
      paid: { origin: "record", today: new Date().toISOString().slice(0, 10) },
    });
    const before = await stored(id);
    const writes = [
      () =>
        run((tx) =>
          saveDocumentContent(tx, {
            orgId: org,
            documentId: id,
            content: priced("134.00"),
          }),
        ),
      () =>
        run((tx) =>
          updateDocument(tx, {
            orgId: org,
            documentId: id,
            content: priced("134.00"),
          }),
        ),
      () =>
        run((tx) =>
          updateDocumentHeader(tx, {
            orgId: org,
            documentId: id,
            changes: { pricesIncludeTax: true },
          }),
        ),
      () =>
        run((tx) =>
          updateDocumentHeader(tx, {
            orgId: org,
            documentId: id,
            changes: { currencyCode: "USD", exchangeRate: "0.92" },
          }),
        ),
    ];
    for (const write of writes) {
      await expect(write()).rejects.toMatchObject({ code: "invalid_status" });
    }
    expect((await stored(id)).payableTotal).toBe(before.payableTotal);
  });

  it("still take notes and the number", async () => {
    const id = await bill();
    await run((tx) =>
      updateDocumentHeader(tx, {
        orgId: org,
        documentId: id,
        changes: { notes: "July", number: "A-1" },
      }),
    );
    expect(await stored(id)).toMatchObject({ notes: "July", number: "A-1" });
  });
});

describe("a corrected supplier", () => {
  it.each([
    ["typed", { paidOn: "2026-12-14" }],
    [
      "automatic",
      {
        paid: {
          origin: "record" as const,
          today: new Date().toISOString().slice(0, 10),
        },
      },
    ],
  ])("moves the %s payment with the bill", async (_, paid) => {
    const id = await bill(paid);
    const contactId = await createContact(db, org);

    await run((tx) =>
      updateBill(tx, { orgId: org, documentId: id, changes: { contactId } }),
    );

    const live = await db
      .select({ contactId: payments.contactId })
      .from(payments)
      .innerJoin(
        paymentAllocations,
        eq(paymentAllocations.paymentId, payments.id),
      )
      .where(
        and(eq(paymentAllocations.documentId, id), isNull(payments.voidedAt)),
      );
    expect(live).toEqual([{ contactId }]);
  });
});
