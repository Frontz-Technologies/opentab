import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  auditEvents,
  documents,
  inboxItems,
  organisations,
  payments,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { execute } from "@/lib/capabilities";
import { seedOrg, seedFile, fileOfItem } from "../helpers/documents-fixtures";
import { setSharedDb } from "../helpers/shared-db-mock";
import { ORG, ctxFor, setupDb } from "../helpers/capability-fixtures";

vi.mock("@/lib/db", async () =>
  (await import("../helpers/shared-db-mock")).sharedDbModule(),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { revalidatePath } from "next/cache";
// The rate look-up opens its own scope: give it the test db.
const { held } = vi.hoisted(() => ({ held: { db: undefined as unknown } }));
vi.mock("@/lib/tenancy", async (original) => {
  const real = await original<typeof import("@/lib/tenancy")>();
  return {
    ...real,
    inOrg: (
      who: Parameters<typeof real.inOrg>[0],
      fn: never,
      options?: object,
    ) => real.inOrg(who, fn, { ...options, base: held.db as never }),
  };
});

let db: Db;
let teardown: () => Promise<void>;
let other: ReturnType<typeof crypto.randomUUID>;

beforeAll(async () => {
  ({ db, teardown } = await setupDb());
  setSharedDb(db);
  held.db = db;
  await db
    .update(organisations)
    .set({ countryCode: "GR" })
    .where(eq(organisations.id, ORG));
  other = (await seedOrg(db as never, "inbox-other")) as typeof other;
});
afterAll(async () => {
  await teardown();
});

let n = 0;

/** A file nobody could read, waiting in the inbox. */
async function waiting(
  orgId: string = ORG,
  over: Partial<typeof inboxItems.$inferInsert> = {},
) {
  n += 1;
  const [row] = await db
    .insert(inboxItems)
    .values({
      orgId,
      direction: "purchase",
      kind: "bill",
      source: "mailbox",
      externalRef: `inbox-cap-${n}`,
      fileId: (
        await seedFile(db, orgId, {
          originalName: `scan-${n}.pdf`,
          sha256: String(n).padStart(64, "b"),
        })
      ).id,
      rawPayloadJson: { read: { state: "failed" } },
      ...over,
    })
    .returning();
  return row;
}

const bill = (name: string, price = "100.00", paidOn?: string) => ({
  counterpartyName: name,
  issueDate: "2026-07-14",
  currencyCode: "EUR",
  attemptId: crypto.randomUUID(),
  lines: [
    {
      name: "Paper",
      quantity: "1",
      unitPrice: price,
      taxes: [{ taxType: "vat", categoryCode: "S", rate: "24" }],
    },
  ],
  ...(paidOn && { paidOn }),
});

const billsOf = (orgId: string, name: string) =>
  db
    .select()
    .from(documents)
    .where(
      and(eq(documents.orgId, orgId), eq(documents.counterpartyName, name)),
    );
const rowOf = async (id: string) =>
  (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

/** The audit rows of the calls about one item. */
const auditAbout = (itemId: string) =>
  db.select().from(auditEvents).where(eq(auditEvents.causeInboxItemId, itemId));

const create = (input: unknown, role?: "accountant") =>
  execute("create_bill_from_inbox", input, ctxFor(db, { role }));

describe("create_bill_from_inbox", () => {
  it("B77: books 124.00 with the file, and a repeat answers with the same bill", async () => {
    const row = await waiting();
    const input = { inboxItemId: row.id, bill: bill("Cap Acme") };

    const first = await create(input);
    const again = await create(input);

    const [made] = await billsOf(ORG, "Cap Acme");
    expect(first).toMatchObject({
      ok: true,
      data: { kind: "saved", id: made.id },
    });
    expect(again).toMatchObject({ ok: true, data: { id: made.id } });
    expect(made).toMatchObject({ payableTotal: "124.00", paidTotal: "0.00" });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: made.id,
    });
    // The repeat answers "saved" again: both rows name the bill.
    const row1 = {
      capability: "create_bill_from_inbox",
      entity: "bill",
      entityId: made.id,
    };
    expect(await auditAbout(row.id)).toMatchObject([row1, row1]);
  });

  it("says that an item was ignored meanwhile, books nothing and keeps the page", async () => {
    const row = await waiting(ORG, {
      status: INBOX_ITEM_STATUS.IGNORED,
      ignoreReason: "user_ignored",
    });
    vi.mocked(revalidatePath).mockClear();

    const out = await create({
      inboxItemId: row.id,
      bill: bill("Cap Ignored"),
    });

    expect(out).toMatchObject({
      ok: false,
      error: { issues: [{ path: "reason", message: "ignored" }] },
    });
    expect(await billsOf(ORG, "Cap Ignored")).toHaveLength(0);
    // A refresh would answer "page not found" and drop what was typed.
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each([
    { name: "create_bill_from_inbox", isNew: false },
    { name: "create_bill_from_inbox", isNew: true },
    { name: "link_inbox_file", isNew: false },
  ] as const)(
    "$name (isNew $isNew) keeps the page for an item that has a document already",
    async ({ name, isNew }) => {
      const row = await waiting();
      const made = await create({
        inboxItemId: row.id,
        bill: bill(`Cap Booked ${name} ${isNew}`),
      });
      const id = (made as { data: { id: string } }).data.id;
      vi.mocked(revalidatePath).mockClear();

      const out = await execute(
        name,
        name === "link_inbox_file"
          ? { inboxItemId: row.id, billId: id }
          : { inboxItemId: row.id, bill: bill("Cap Again"), isNew },
        ctxFor(db),
      );

      expect(out).toMatchObject({ ok: true, data: { kind: "booked", id } });
      // A refresh would redirect and drop the typed form with its panel.
      expect(revalidatePath).not.toHaveBeenCalled();
    },
  );

  it("B76: refuses a total of 0.00 and leaves the item", async () => {
    const row = await waiting();
    const out = await create({
      inboxItemId: row.id,
      bill: bill("Cap Zero", "0.00"),
    });
    expect(out).toMatchObject({
      ok: false,
      error: { issues: [{ path: "reason", message: "inbox_zero_total" }] },
    });
    expect(await billsOf(ORG, "Cap Zero")).toHaveLength(0);
    expect((await rowOf(row.id)).documentId).toBeNull();
  });

  it("is refused to a role without books.write", async () => {
    const row = await waiting();
    const out = await create(
      { inboxItemId: row.id, bill: bill("Cap Role") },
      "accountant",
    );
    expect(out).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(await billsOf(ORG, "Cap Role")).toHaveLength(0);
  });

  it("B80: another organisation's item is not found and stays", async () => {
    const row = await waiting(other);
    const out = await create({
      inboxItemId: row.id,
      bill: bill("Cap Steal"),
    });
    expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await billsOf(ORG, "Cap Steal")).toHaveLength(0);
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.UNMATCHED,
      documentId: null,
    });
  });
});

describe("create_bill_from_inbox with a supplier credit", () => {
  it("books the credit and takes the item off; a bill of it is refused", async () => {
    const row = await waiting(ORG, { kind: "supplier_credit" });
    const credit = bill("Cap Credit", "50.00");

    expect(await create({ inboxItemId: row.id, bill: credit })).toMatchObject({
      ok: false,
      error: { issues: [{ path: "reason", message: "credit_note" }] },
    });
    const out = await create({
      inboxItemId: row.id,
      supplierCredit: credit,
    });

    const [made] = await billsOf(ORG, "Cap Credit");
    expect(out).toMatchObject({
      ok: true,
      data: { kind: "saved", id: made.id },
    });
    expect(made).toMatchObject({
      kind: "supplier_credit",
      payableTotal: "62.00",
    });
    expect((await rowOf(row.id)).documentId).toBe(made.id);
  });
});

describe("create_supplier_credit with the file of a waiting credit note", () => {
  it("attaches the file and takes the item off", async () => {
    const row = await waiting(ORG, { kind: "supplier_credit" });
    const file = await fileOfItem(db, row);

    const out = await execute(
      "create_supplier_credit",
      { ...bill("Cap Filed", "50.00"), fileId: file.id },
      ctxFor(db),
    );

    const [made] = await billsOf(ORG, "Cap Filed");
    expect(out).toMatchObject({ ok: true, data: { id: made.id } });
    expect((await rowOf(row.id)).documentId).toBe(made.id);
  });
});

describe("link_inbox_file", () => {
  const link = (input: unknown, role?: "accountant") =>
    execute("link_inbox_file", input, ctxFor(db, { role }));
  const madeBill = async (
    name: string,
  ): Promise<ReturnType<typeof crypto.randomUUID>> => {
    const made = await execute("create_bill", bill(name), ctxFor(db));
    if (!made.ok) throw new Error(made.error.message);
    return (made.data as { id: ReturnType<typeof crypto.randomUUID> }).id;
  };

  it("B93: puts the file on the bill that has the purchase, and pays nothing", async () => {
    const id = await madeBill("Cap Linked");
    const row = await waiting();

    const out = await link({ inboxItemId: row.id, billId: id });

    expect(out).toMatchObject({ ok: true, data: { kind: "saved", id } });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      documentId: id,
    });
    expect(await billsOf(ORG, "Cap Linked")).toHaveLength(1);
    expect(
      await db.select().from(payments).where(eq(payments.orgId, ORG)),
    ).toHaveLength(0);
    expect(await auditAbout(row.id)).toMatchObject([
      { capability: "link_inbox_file", entity: "bill", entityId: id },
    ]);
  });

  it("links to neither a void bill nor another organisation's", async () => {
    const gone = await madeBill("Cap Void");
    await db
      .update(documents)
      .set({ status: "void", voidedAt: new Date() })
      .where(eq(documents.id, gone));
    const theirs = await execute("create_bill", bill("Cap Theirs"), {
      ...ctxFor(db),
      principal: { ...ctxFor(db).principal, orgId: other },
    });
    if (!theirs.ok) throw new Error(theirs.error.message);
    const foreign = (theirs.data as { id: string }).id;

    for (const billId of [gone, foreign]) {
      const row = await waiting();
      expect(await link({ inboxItemId: row.id, billId })).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
      expect(await rowOf(row.id)).toMatchObject({
        status: INBOX_ITEM_STATUS.UNMATCHED,
        documentId: null,
      });
    }
  });

  it("links neither another organisation's item nor for an accountant", async () => {
    const id = await madeBill("Cap Foreign");
    const row = await waiting(other);
    expect(await link({ inboxItemId: row.id, billId: id })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    const mine = await waiting();
    expect(
      await link({ inboxItemId: mine.id, billId: id }, "accountant"),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect((await rowOf(row.id)).documentId).toBeNull();
    expect((await rowOf(mine.id)).documentId).toBeNull();
  });
});
