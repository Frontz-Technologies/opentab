import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
  DOCUMENT_FLAG_KIND,
  INBOX_ITEM_LINK_METHOD,
  INBOX_ITEM_STATUS,
  type InboxItem,
} from "@opentab/db/schema";
import { planFor, seedOrg, storedRow } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));
// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: serialReentrantLock(),
}));

import { draftKeyFor } from "@/lib/inbox";
import type { WriteRequest } from "@/lib/inbox/apply";
import type { DraftPlan } from "@/lib/inbox/draft-expense";
import { linkTo, writeInTurn } from "./helpers/write-row";

describe("writeRow", () => {
  let teardown: () => Promise<void>;
  let counter = 0;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => teardown());

  const key = () => `K-${(counter += 1)}-${randomUUID()}`;
  const billRows = (orgId: string) => purchasesOf(db(), orgId);
  const newOrg = () => seedOrg(db(), `apply-${(counter += 1)}-${randomUUID()}`);
  const plan = (
    orgId: string,
    total = "124.00",
    vat = "24.00",
    afterInsert?: DraftPlan["afterInsert"],
  ) => planFor(db(), orgId, total, vat, { afterInsert });

  /** A request for a new bill of 124.00; override what a test cares about. */
  const asNew = async (
    orgId: string,
    over: Partial<WriteRequest> = {},
  ): Promise<WriteRequest> => ({
    choice: { kind: "new" },
    method: INBOX_ITEM_LINK_METHOD.NEW,
    plan: await plan(orgId),
    claim: {},
    key: key(),
    ...over,
  });
  const toWaiting = (orgId: string, id: string) =>
    asNew(orgId, {
      choice: { kind: "link", target: { type: "source", id } },
    });
  const write = (orgId: string, row: InboxItem, req: WriteRequest) =>
    writeInTurn(db(), orgId, row, req);
  const rowOf = async (id: string) =>
    (await db().select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

  it("creates the bill and replays a retry of its row", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    const req = await asNew(org);
    const first = await write(org, row, req);
    expect(first.kind).toBe("created");
    expect((await billRows(org))[0].importIdempotencyKey).toBe(req.key);
    const again = await write(org, await rowOf(row.id), req);
    expect(again).toEqual({ ...first, replayed: true });
    expect(await billRows(org)).toHaveLength(1);
  });

  it("new writes although the same bill exists", async () => {
    const org = await newOrg();
    await seedBill(db(), org);
    const res = await write(org, await storedRow(db(), org), await asNew(org));
    expect(res.kind).toBe("created");
    expect(await billRows(org)).toHaveLength(2);
  });

  it("links the row to a bill", async () => {
    const org = await newOrg();
    const e1 = await seedBill(db(), org);
    const row = await storedRow(db(), org);
    const res = await write(org, row, linkTo(e1.id));
    expect(res).toEqual({ kind: "linked", id: e1.id });
    expect((await rowOf(row.id)).documentId).toBe(e1.id);
    expect(await billRows(org)).toHaveLength(1);
  });

  it("a link to a missing bill is changed", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    const res = await write(org, row, linkTo(randomUUID()));
    expect(res.kind).toBe("changed");
    expect(await billRows(org)).toHaveLength(0);
  });

  it("a link to another organisation's bill is changed", async () => {
    const org = await newOrg();
    const other = await newOrg();
    const foreign = await seedBill(db(), other);
    const row = await storedRow(db(), org);
    const res = await write(org, row, linkTo(foreign.id));
    expect(res.kind).toBe("changed");
    expect((await rowOf(row.id)).documentId).toBeNull();
    expect(await billRows(other)).toHaveLength(1);
  });

  it("a link to a waiting record writes the bill and links it", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org);
    const own = await storedRow(db(), org);
    const res = await write(org, own, await toWaiting(org, w.id));
    expect(res.kind).toBe("created");
    expect(await billRows(org)).toHaveLength(1);
    expect(await rowOf(w.id)).toMatchObject({
      status: INBOX_ITEM_STATUS.MATCHED,
      linkMethod: INBOX_ITEM_LINK_METHOD.NEW,
      documentId: (res as { id: string }).id,
    });
  });

  it.each([
    ["another total", { amount: "130.00" }],
    ["other VAT", { bookedVat: "10.00" }],
  ])(
    "a waiting record with %s is not linked: it stays waiting",
    async (_n, over) => {
      const org = await newOrg();
      const w = await storedRow(db(), org, over);
      const own = await storedRow(db(), org);
      const res = await write(org, own, await toWaiting(org, w.id));
      expect(res.kind).toBe("created");
      expect(await billRows(org)).toHaveLength(1);
      expect(await rowOf(w.id)).toMatchObject({
        status: INBOX_ITEM_STATUS.UNMATCHED,
        documentId: null,
      });
    },
  );

  it("a link to a flagged waiting record is changed", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org);
    await db().insert(documentFlags).values({
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      inboxItemId: w.id,
    });
    const own = await storedRow(db(), org);
    const res = await write(org, own, await toWaiting(org, w.id));
    expect(res.kind).toBe("changed");
    expect(await billRows(org)).toHaveLength(0);
    expect((await rowOf(w.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });

  it("a waiting record matched during the insert is changed and leaves nothing", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org);
    const own = await storedRow(db(), org);
    const res = await write(org, own, {
      ...(await toWaiting(org, w.id)),
      plan: await plan(org, "124.00", "24.00", async (tx, expense) => {
        await tx
          .update(inboxItems)
          .set({ status: INBOX_ITEM_STATUS.MATCHED, documentId: expense.id })
          .where(eq(inboxItems.id, w.id));
      }),
    });
    expect(res.kind).toBe("changed");
    expect(await billRows(org)).toHaveLength(0);
  });

  it("refuses an invoice target", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    const req = await asNew(org, {
      choice: {
        kind: "link",
        target: { type: "invoice", id: randomUUID() },
      },
    });
    await expect(write(org, row, req)).rejects.toThrow(/invoice/);
    expect(await billRows(org)).toHaveLength(0);
  });

  it("a retried link to a waiting record replays", async () => {
    const org = await newOrg();
    const w = await storedRow(db(), org);
    const own = await storedRow(db(), org);
    const req = await toWaiting(org, w.id);
    const first = await write(org, own, req);
    const again = await write(org, await rowOf(own.id), req);
    expect(first.kind).toBe("created");
    expect(again).toEqual({ ...first, replayed: true });
    expect(await billRows(org)).toHaveLength(1);
  });

  it("a row already taken is changed and leaves nothing", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org, {
      status: INBOX_ITEM_STATUS.IGNORED,
    });
    const res = await write(org, row, await asNew(org));
    expect(res.kind).toBe("changed");
    expect(await billRows(org)).toHaveLength(0);
  });

  describe("a failed write is reviewed with the real differences", () => {
    const bigger = { amount: "150.00", bookedVat: "30.00" };
    const differences = [
      { field: "amount", ours: "124.00", theirs: "150.00" },
      { field: "vat", ours: "24.00", theirs: "30.00" },
    ];

    it("A-1 a link that differs lists the amount and VAT differences only", async () => {
      const org = await newOrg();
      const e1 = await seedBill(db(), org);
      const row = await storedRow(db(), org, bigger);
      const res = await write(org, row, linkTo(e1.id));
      expect(res).toMatchObject({
        kind: "review",
        decision: {
          reason: "values_differ",
          candidates: [{ type: "expense", id: e1.id }],
          differences,
        },
      });
      expect(await billRows(org)).toHaveLength(1);
    });

    it("a link that fails after writing rolls back", async () => {
      const org = await newOrg();
      const e1 = await seedBill(db(), org);
      const row = await storedRow(db(), org, { bookedVat: "30.00" });
      const res = await write(org, row, linkTo(e1.id));
      expect(res.kind).toBe("review");
      expect(await rowOf(row.id)).toMatchObject({
        status: INBOX_ITEM_STATUS.UNMATCHED,
        documentId: null,
      });
    });

    it("A-2 a key that holds a bill of another total names that bill", async () => {
      const org = await newOrg();
      const req = await asNew(org);
      const first = await write(org, await storedRow(db(), org), req);
      const row = await storedRow(db(), org, bigger);
      const res = await write(org, row, {
        ...req,
        plan: await plan(org, "150.00", "30.00"),
      });
      expect(res).toMatchObject({
        kind: "review",
        decision: {
          candidates: [{ type: "expense", id: (first as { id: string }).id }],
          differences,
        },
      });
      expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
      expect(await billRows(org)).toHaveLength(1);
    });

    it("A-3 a fresh draft has no candidate and no differences", async () => {
      const org = await newOrg();
      const req = await asNew(org, {
        plan: await plan(org, "124.00", "10.00"),
      });
      const res = await write(org, await storedRow(db(), org), req);
      expect(res).toMatchObject({
        kind: "review",
        decision: { candidates: [], differences: [] },
      });
      expect(await billRows(org)).toHaveLength(0);
    });

    it("A-5 a waiting record names itself and has no differences", async () => {
      const org = await newOrg();
      const w = await storedRow(db(), org);
      const own = await storedRow(db(), org);
      const res = await write(org, own, {
        ...(await toWaiting(org, w.id)),
        plan: await plan(org, "124.00", "10.00"),
      });
      expect(res).toMatchObject({
        kind: "review",
        decision: {
          candidates: [{ type: "source", id: w.id }],
          differences: [],
        },
      });
      expect(await billRows(org)).toHaveLength(0);
    });
  });

  it("a link to a bill is not answered by a replay", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    const req = await asNew(org);
    await write(org, row, req);
    const e1 = await seedBill(db(), org);
    const res = await write(org, await rowOf(row.id), linkTo(e1.id, req.key));
    expect(res.kind).toBe("changed");
  });

  describe("a second MARK of one UID, under the real draft key", () => {
    const second = async (org: string, over = {}) => {
      const a = await storedRow(db(), org, { sourceUid: "UID-X" });
      const first = await write(
        org,
        a,
        await asNew(org, { key: draftKeyFor(a) }),
      );
      const b = await storedRow(db(), org, { sourceUid: "UID-X", ...over });
      expect(draftKeyFor(b)).toBe(draftKeyFor(a));
      return { a, b, first: first as { id: string } };
    };

    it("links the second record when the total is the same", async () => {
      const org = await newOrg();
      const { b, first } = await second(org);
      const res = await write(
        org,
        b,
        await asNew(org, { key: draftKeyFor(b) }),
      );
      expect(res).toEqual({ kind: "linked", id: first.id });
      expect(await rowOf(b.id)).toMatchObject({
        status: INBOX_ITEM_STATUS.MATCHED,
        documentId: first.id,
      });
      expect(await billRows(org)).toHaveLength(1);
    });

    it("reviews the second record when the total differs, never a silent replay", async () => {
      const org = await newOrg();
      const { b } = await second(org, {
        amount: "130.00",
        bookedVat: "25.16",
      });
      const res = await write(
        org,
        b,
        await asNew(org, {
          key: draftKeyFor(b),
          plan: await plan(org, "130.00", "25.16"),
        }),
      );
      expect(res.kind).toBe("review");
      expect((await rowOf(b.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
      expect(await billRows(org)).toHaveLength(1);
    });

    it("books its own bill under its own key, once", async () => {
      const org = await newOrg();
      const { b, first } = await second(org);
      const req = await asNew(org, { key: draftKeyFor(b, { own: true }) });
      const own = await write(org, b, req);
      const again = await write(org, await rowOf(b.id), req);
      expect(own.kind).toBe("created");
      expect((own as { id: string }).id).not.toBe(first.id);
      expect(again).toEqual({ ...own, replayed: true });
      expect(await billRows(org)).toHaveLength(2);
    });
  });

  it("rolls back when the insert throws after writing", async () => {
    const org = await newOrg();
    const row = await storedRow(db(), org);
    const req = await asNew(org, {
      plan: await plan(org, "124.00", "24.00", async () => {
        throw new Error("boom");
      }),
    });
    await expect(write(org, row, req)).rejects.toThrow("boom");
    expect(await billRows(org)).toHaveLength(0);
    expect((await rowOf(row.id)).status).toBe(INBOX_ITEM_STATUS.UNMATCHED);
  });
});
