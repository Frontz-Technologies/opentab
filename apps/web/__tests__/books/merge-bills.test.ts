import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import { documents, paymentAllocations, payments } from "@opentab/db/schema";
import {
  createBill,
  type ConfirmedPayments,
  createDocumentLink,
  creditedAmount,
  mergeBills,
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

const priced = (price: string): ContentInput => ({
  mode: "computed",
  lines: [{ name: "Rent", quantity: "1", unitPrice: price, taxes: [] }],
});

type How = "unpaid" | "auto" | "typed" | "undone" | "half";

/** A bill of 124.00 (or `price`) in the state `how`. */
async function bill(how: How, price = "124.00", orgId = org) {
  const document: NewDocument = {
    orgId,
    kind: "bill",
    origin: "manual",
    counterpartyName: "Acme",
    issueDate: "2026-12-14",
    currencyCode: "EUR",
    content: priced(price),
  };
  const { id } = await run(
    (tx) =>
      createBill(tx, {
        document,
        ...(how === "typed" && { paidOn: "2026-12-15" }),
        ...((how === "auto" || how === "undone") && {
          paid: {
            origin: "file" as const,
            proof: "VISA APPROVED",
            today: new Date().toISOString().slice(0, 10),
          },
        }),
      }),
    orgId,
  );
  if (how === "undone") {
    await run(
      (tx) => updateBill(tx, { orgId, documentId: id, paidOn: null }),
      orgId,
    );
  }
  if (how === "half") {
    await run(
      (tx) =>
        recordPayment(tx, {
          orgId,
          direction: "out",
          paidOn: "2026-12-15",
          amount: "50.00",
          currencyCode: "EUR",
          allocations: [{ documentId: id, amount: "50.00" }],
        }),
      orgId,
    );
  }
  return id;
}

const merge = (keepId: string, dropId: string, confirmed?: ConfirmedPayments) =>
  run((tx) => mergeBills(tx, { orgId: org, keepId, dropId, confirmed }));

const paymentOn = async (documentId: string) =>
  (
    await db
      .select({ id: paymentAllocations.paymentId })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.documentId, documentId))
  )[0].id;

const stored = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

const livePayments = (id: string) =>
  db
    .select({
      amount: payments.amount,
      origin: payments.origin,
      proof: payments.proof,
      paidOn: payments.paidOn,
    })
    .from(payments)
    .innerJoin(
      paymentAllocations,
      eq(paymentAllocations.paymentId, payments.id),
    )
    .where(
      and(eq(paymentAllocations.documentId, id), isNull(payments.voidedAt)),
    );

describe("same document: which payment stays (B71, B94)", () => {
  it.each<[How, How, string | null]>([
    ["auto", "auto", "file"],
    ["auto", "typed", "manual"],
    ["typed", "auto", "manual"],
    ["typed", "typed", "manual"],
    ["undone", "auto", null],
    ["auto", "undone", null],
    ["unpaid", "auto", "file"],
    ["unpaid", "typed", "manual"],
    ["unpaid", "undone", null],
    ["auto", "unpaid", "file"],
    ["undone", "typed", "manual"],
    ["typed", "undone", "manual"],
  ])("older %s, newer %s", async (older, newer, origin) => {
    const keep = await bill(older);
    const drop = await bill(newer);

    const bothTyped = older === "typed" && newer === "typed";
    if (bothTyped) {
      await expect(merge(keep, drop)).rejects.toMatchObject({
        code: "unconfirmed_payment",
      });
    }
    await merge(
      keep,
      drop,
      bothTyped
        ? { staysId: await paymentOn(keep), goesId: await paymentOn(drop) }
        : undefined,
    );

    expect(await stored(drop)).toMatchObject({
      status: "void",
      voidReason: "duplicate",
      paidTotal: "0.00",
    });
    expect((await livePayments(keep)).map((p) => p.origin)).toEqual(
      origin ? [origin] : [],
    );
    expect((await stored(keep)).paidTotal).toBe(origin ? "124.00" : "0.00");
    expect(await livePayments(drop)).toEqual([]);
  });

  it("moves an automatic payment with its proof and day", async () => {
    const keep = await bill("unpaid");
    const drop = await bill("auto");
    await merge(keep, drop);
    expect(await livePayments(keep)).toEqual([
      {
        amount: "124.00",
        origin: "file",
        proof: "VISA APPROVED",
        paidOn: "2026-12-14",
      },
    ]);
  });
});

describe("same document: what is refused, with nothing moved (B39)", () => {
  it.each<[string, How, string, How, string]>([
    ["a payment that does not fit", "unpaid", "124.00", "typed", "134.00"],
    ["a part payment on the older", "half", "124.00", "typed", "124.00"],
    ["a part payment on the newer", "unpaid", "124.00", "half", "124.00"],
    ["two payments of different amounts", "typed", "124.00", "typed", "134.00"],
  ])("%s", async (_, older, olderPrice, newer, newerPrice) => {
    const keep = await bill(older, olderPrice);
    const drop = await bill(newer, newerPrice);
    const before = [await stored(keep), await stored(drop)];

    await expect(merge(keep, drop)).rejects.toMatchObject({
      name: "InvalidContentError",
    });

    expect([await stored(keep), await stored(drop)]).toEqual(before);
  });

  it("a closed period", async () => {
    const other = await createOrg(db);
    const keep = await bill("unpaid", "124.00", other);
    const drop = await bill("auto", "124.00", other);
    await closePeriod(db, other, "2026-12-01", "2026-12-31");
    await expect(
      run(
        (tx) => mergeBills(tx, { orgId: other, keepId: keep, dropId: drop }),
        other,
      ),
    ).rejects.toMatchObject({ name: "PeriodClosedError" });
    expect((await stored(drop)).status).toBe("booked");
  });

  it("the bill of another organisation", async () => {
    const other = await createOrg(db);
    const keep = await bill("unpaid");
    const drop = await bill("unpaid", "124.00", other);
    await expect(merge(keep, drop)).rejects.toMatchObject({
      name: "DocumentNotFoundError",
    });
  });
});

describe("same document: a supplier credit on the newer (B37)", () => {
  it("moves to the bill that stays", async () => {
    const keep = await bill("unpaid");
    const drop = await bill("unpaid");
    const credit = await createDocument(db, org, "supplier_credit", {
      payable: "62.00",
      contactId: null,
      counterpartyName: "Acme",
    });
    await run((tx) =>
      createDocumentLink(tx, {
        orgId: org,
        fromDocumentId: credit,
        toDocumentId: drop,
        type: "credits",
        amount: "62.00",
      }),
    );

    await merge(keep, drop);

    expect(await run((tx) => creditedAmount(tx, org, keep))).toBe("62.00");
  });
});
