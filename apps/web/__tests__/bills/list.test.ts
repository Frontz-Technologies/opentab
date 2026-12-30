import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  createBill,
  createDocument,
  createSale,
  recordPayment,
  voidBill,
  type NewDocument,
} from "@/lib/books";
import { countBillNeeds, listBills } from "@/lib/expenses/bill-list";
import { asApp, createOrg } from "../books/writer-fixtures";

let db: TestDatabase;
let teardown: () => Promise<void>;
let org: string;
let other: string;
const ids: Record<string, string> = {};

type Tx = Parameters<typeof createBill>[0];
const run = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) =>
  asApp(db, orgId, fn);

function doc(
  orgId: string,
  over: Partial<NewDocument> = {},
  price = "100",
): NewDocument {
  return {
    orgId,
    kind: "bill",
    origin: "manual",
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
          taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
        },
      ],
    },
    ...over,
  };
}
const bill = (
  over: Partial<NewDocument> = {},
  rest: { paidOn?: string } = {},
) =>
  run(org, (tx) => createBill(tx, { document: doc(org, over), ...rest })).then(
    (made) => made.id,
  );

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  org = await createOrg(db);
  other = await createOrg(db);
  ids.open = await bill({ number: "A-1" });
  ids.part = await bill({
    counterpartyName: "Βήτα ΑΕ",
    issueDate: "2026-12-13",
  });
  await run(org, (tx) =>
    recordPayment(tx, {
      orgId: org,
      direction: "out",
      paidOn: "2026-12-15",
      amount: "50.00",
      currencyCode: "EUR",
      allocations: [{ documentId: ids.part, amount: "50.00" }],
    }),
  );
  ids.paid = await bill({ issueDate: "2026-12-12" }, { paidOn: "2026-12-12" });
  ids.voided = await bill({ issueDate: "2026-12-11" });
  await run(org, (tx) =>
    voidBill(tx, { orgId: org, documentId: ids.voided, withPayment: false }),
  );
  ids.credit = (
    await run(org, (tx) =>
      createDocument(
        tx,
        doc(org, { kind: "supplier_credit", issueDate: "2026-12-10" }, "50"),
      ),
    )
  ).id;
  await run(other, (tx) => createBill(tx, { document: doc(other) }));
});
afterAll(async () => {
  await teardown();
});

const page = (over: Partial<Parameters<typeof listBills>[2]> = {}) =>
  run(org, (tx) => listBills(tx, org, { chip: "all", ...over }));
const idsOf = async (over: Parameters<typeof page>[0]) =>
  (await page(over)).rows.map((r) => r.id);

describe("the expense list", () => {
  it("shows bills and credits of the organisation, newest first, without void ones", async () => {
    const { rows, total } = await page();
    expect(rows.map((r) => r.id)).toEqual([
      ids.open,
      ids.part,
      ids.paid,
      ids.credit,
    ]);
    expect(total).toBe(4);
  });

  it("gives what is open for a bill and nothing for a credit", async () => {
    const { rows } = await page();
    expect(rows.map((r) => [r.state, r.openBalance])).toEqual([
      ["unpaid", "124.00"],
      ["partly_paid", "74.00"],
      ["paid", "0.00"],
      ["credit", null],
    ]);
  });

  it("filters by the chips", async () => {
    expect(await idsOf({ chip: "unpaid" })).toEqual([ids.open, ids.part]);
    expect(await idsOf({ chip: "paid" })).toEqual([ids.paid]);
    expect(await idsOf({ chip: "void" })).toEqual([ids.voided]);
    expect((await page({ chip: "void" })).rows[0].state).toBe("void");
  });

  it("searches by supplier and number without case or accents", async () => {
    expect(await idsOf({ q: "βητα" })).toEqual([ids.part]);
    expect(await idsOf({ q: "a-1" })).toEqual([ids.open]);
    expect(await idsOf({ q: "%" })).toEqual([]);
  });

  it("limits by date and pages", async () => {
    expect(await idsOf({ from: "2026-12-13", to: "2026-12-13" })).toEqual([
      ids.part,
    ]);
    const second = await page({ limit: 1, offset: 1 });
    expect([second.rows[0].id, second.total]).toEqual([ids.part, 4]);
  });

  it("counts what still needs a fix and lists only those", async () => {
    const counts = await run(org, (tx) => countBillNeeds(tx, org));
    expect(counts).toEqual({ any: 4, receipt: 4, category: 4, vat: 0 });
    const { rows } = await page({ needs: "receipt" });
    expect(rows.map((r) => r.needs)).toEqual(
      Array(4).fill(["receipt", "category"]),
    );
    expect(await idsOf({ needs: "vat" })).toEqual([]);
  });

  it("shows nothing of another organisation", async () => {
    const theirs = await run(other, (tx) =>
      listBills(tx, other, { chip: "all" }),
    );
    expect(theirs.total).toBe(1);
  });
});

describe("the state of an expense", () => {
  it("says credited for a bill its credits settled, and nothing due for a zero one", async () => {
    const third = await createOrg(db);
    const settled = await run(third, (tx) =>
      createBill(tx, { document: doc(third) }),
    );
    await run(third, (tx) =>
      createSale(tx, {
        document: doc(third, { kind: "supplier_credit" }),
        credits: [{ toDocumentId: settled.id, amount: "124.00" }],
        issue: false,
        now: new Date("2026-12-14"),
      }),
    );
    const free = await run(third, (tx) =>
      createBill(tx, {
        document: doc(third, { issueDate: "2026-12-01" }, "0"),
      }),
    );
    const { rows } = await run(third, (tx) =>
      listBills(tx, third, { chip: "all" }),
    );
    const states = new Map(rows.map((r) => [r.id, r.state]));
    expect(states.get(settled.id)).toBe("credited");
    expect(states.get(free.id)).toBe("nothing_due");
  });
});

describe("searching expenses", () => {
  it("finds one by its description, without case or accents", async () => {
    const third = await createOrg(db);
    const made = await run(third, (tx) =>
      createBill(tx, {
        document: doc(third, { notes: "Συνδρομή γραφείου" }),
      }),
    );
    const { rows } = await run(third, (tx) =>
      listBills(tx, third, { chip: "all", q: "συνδρομη" }),
    );
    expect(rows.map((r) => r.id)).toEqual([made.id]);
  });
});
