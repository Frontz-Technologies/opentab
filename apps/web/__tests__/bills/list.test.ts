import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents, expenseCategories, files } from "@opentab/db/schema";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  attachFile,
  createBill,
  createDocument,
  createSale,
  recordPayment,
  voidBill,
  type NewDocument,
} from "@/lib/books";
import { buildContext, execute } from "@/lib/capabilities";
import { billState } from "@/app/(app)/expenses/bill-state";
import { billSearchInput } from "@/app/(app)/expenses/bill-params";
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

async function attach(orgId: string, documentId: string) {
  const [file] = await db
    .insert(files)
    .values({
      orgId,
      storageKey: randomUUID(),
      sha256: randomUUID().replace(/-/g, "").repeat(2),
      mimeType: "application/pdf",
      size: 1,
      originalName: "bill.pdf",
      storedAt: new Date(),
    })
    .returning();
  await run(orgId, (tx) =>
    attachFile(tx, {
      orgId,
      documentId,
      fileId: file.id,
      provenance: "manual",
    }),
  );
}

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

type Search = Extract<
  Awaited<ReturnType<typeof execute<"search_bills">>>,
  { ok: true }
>["data"];

async function search(orgId: string, input: object = {}): Promise<Search> {
  const ctx = buildContext({
    principal: { orgId, userId: randomUUID(), role: "owner", demo: false },
    countryCode: "GR",
    baseCurrency: "EUR",
    locale: "en",
    timeZone: "UTC",
    now: () => new Date("2026-12-20T12:00:00Z"),
    db: db as unknown as Tx,
  });
  const result = await execute("search_bills", input, ctx);
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
}
/** The list the page asks for. */
const page = (over: Partial<Parameters<typeof billSearchInput>[0]> = {}) =>
  search(org, billSearchInput({ chip: "all", q: "", page: 1, ...over }));
const idsOf = async (over: Parameters<typeof page>[0]) =>
  (await page(over)).items.map((r) => r.id);

describe("the expense list", () => {
  it("shows bills and credits of the organisation, newest first, without void ones", async () => {
    const { items, total } = await page();
    expect(items.map((r) => r.id)).toEqual([
      ids.open,
      ids.part,
      ids.paid,
      ids.credit,
    ]);
    expect(total).toBe(4);
  });

  it("gives what is open for a bill and nothing for a credit", async () => {
    const { items } = await page();
    expect(items.map((r) => [billState(r), r.openBalance])).toEqual([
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
    expect(billState((await page({ chip: "void" })).items[0])).toBe("void");
  });

  it("searches by supplier and number without case or accents", async () => {
    expect(await idsOf({ q: "βητα" })).toEqual([ids.part]);
    expect(await idsOf({ q: "a-1" })).toEqual([ids.open]);
    expect(await idsOf({ q: "%" })).toEqual([]);
  });

  it("pages by offset and by cursor, the later entry of one day first", async () => {
    const third = await createOrg(db);
    const made: string[] = [];
    for (let i = 0; i < 27; i++) {
      made.push(
        await run(third, (tx) => createBill(tx, { document: doc(third) })).then(
          (b) => b.id,
        ),
      );
    }
    const newestFirst = [...made].reverse();
    const ids = (p: Search) => p.items.map((r) => r.id);
    const first = await search(
      third,
      billSearchInput({ chip: "all", q: "", page: 1 }),
    );
    const second = await search(
      third,
      billSearchInput({ chip: "all", q: "", page: 2 }),
    );
    expect([...ids(first), ...ids(second)]).toEqual(newestFirst);
    expect([first.total, second.total, second.needsCounts?.any]).toEqual([
      27, 27, 27,
    ]);
    const next = await search(third, { cursor: first.nextCursor, limit: 25 });
    expect(ids(next)).toEqual(ids(second));
  });

  it("walks a cursor over expenses entered at the same moment", async () => {
    const third = await createOrg(db);
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      made.push(
        await run(third, (tx) => createBill(tx, { document: doc(third) })).then(
          (b) => b.id,
        ),
      );
    }
    await db
      .update(documents)
      .set({ createdAt: new Date("2026-12-14T08:00:00Z") })
      .where(eq(documents.orgId, third));
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const next = await search(third, { limit: 2, cursor });
      seen.push(...next.items.map((r) => r.id));
      cursor = next.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([...made].sort().reverse());
  });

  it("lists one kind when asked, and no credit on a payment view", async () => {
    expect((await search(org, { kind: "bill" })).items).not.toContainEqual(
      expect.objectContaining({ id: ids.credit }),
    );
    expect(
      (await search(org, { kind: "supplier_credit" })).items.map((r) => r.id),
    ).toEqual([ids.credit]);
    const none = await search(org, {
      kind: "supplier_credit",
      view: "unpaid",
    });
    expect([none.items, none.total]).toEqual([[], 0]);
  });

  it("combines a payment view with a need", async () => {
    const found = await search(org, { view: "paid", needs: "receipt" });
    expect(found.items.map((r) => r.id)).toEqual([ids.paid]);
    expect(found.needsCounts).toBeUndefined();
  });

  it("counts what still needs a fix, whatever the filter", async () => {
    const { needsCounts } = await page({ chip: "paid", q: "nothing" });
    expect(needsCounts).toEqual({ any: 4, receipt: 4, category: 4, vat: 0 });
  });

  it("lists only what needs each fix", async () => {
    const third = await createOrg(db);
    const [category] = await db
      .insert(expenseCategories)
      .values({ orgId: third, groupCode: "other", code: "rent", name: "Rent" })
      .returning();
    const make = (over: Partial<NewDocument>, price?: string) =>
      run(third, (tx) =>
        createBill(tx, { document: doc(third, over, price) }),
      ).then((b) => b.id);
    const filed = { categoryId: category.id };
    const noFile = await make({ ...filed, issueDate: "2026-12-03" });
    const noCategory = await make({ issueDate: "2026-12-02" });
    const noVat = await make({
      ...filed,
      issueDate: "2026-12-01",
      content: {
        mode: "computed",
        lines: [{ name: "Fee", quantity: "1", unitPrice: "10", taxes: [] }],
      },
    });
    for (const documentId of [noCategory, noVat]) {
      await attach(third, documentId);
    }
    const listed = async (needs: "any" | "receipt" | "category" | "vat") => {
      const found = await search(third, { needs, withNeedsCounts: true });
      expect(found.total).toBe(found.needsCounts![needs]);
      return found.items.map((r) => [r.id, r.needs]);
    };
    expect(await listed("receipt")).toEqual([[noFile, ["receipt"]]]);
    expect(await listed("category")).toEqual([[noCategory, ["category"]]]);
    expect(await listed("vat")).toEqual([[noVat, ["vat"]]]);
    expect((await listed("any")).map(([id]) => id)).toEqual([
      noFile,
      noCategory,
      noVat,
    ]);
    expect((await search(third)).items[0].categoryName).toBe("Rent");
    const both = await make({ issueDate: "2026-11-30" });
    expect((await listed("any")).at(-1)).toEqual([
      both,
      ["receipt", "category"],
    ]);
  });

  it("shows nothing of another organisation", async () => {
    const theirs = await search(other, { withNeedsCounts: true });
    expect(theirs.total).toBe(1);
    expect(theirs.needsCounts?.any).toBe(1);
    expect(theirs.items.map((r) => r.id)).not.toContain(ids.open);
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
    const { items } = await search(third);
    const states = new Map(items.map((r) => [r.id, billState(r)]));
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
    const { items } = await search(third, { query: "συνδρομη" });
    expect(items.map((r) => r.id)).toEqual([made.id]);
  });
});
