import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documents,
  expenses,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  type InboundDocument,
} from "@opentab/db/schema";
import { PeriodClosedError } from "@/lib/books";
import { asApp, closePeriod, createDocument } from "./books/writer-fixtures";
import { seedExpense, seedOrg } from "./helpers/documents-fixtures";
import {
  ARRIVING,
  BASE_BILL,
  NOT_A_CANDIDATE,
  storedRecord,
} from "./helpers/bill-matching-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection: no advisory lock (the race test uses the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

import { claimAndFill } from "@/lib/documents/claim";
import { linkDocumentToBill } from "@/lib/documents/link";
import { applyReconciled, findReplay } from "@/lib/documents/apply";
import { reconcileDocument } from "@/lib/documents/reconcile";
import { loadBills } from "@/lib/documents/bill-candidates";
import { DOCUMENT_READ_KINDS } from "@/lib/documents/read-kinds";

const OPEN = ["bill", "supplier_credit"] as const;
let db: TestDatabase;
let teardown: () => Promise<void>;
let orgA: string;
let orgB: string;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
  orgA = await seedOrg(db, "bm-a");
  orgB = await seedOrg(db, "bm-b");
});
afterAll(async () => teardown());

const bill = (orgId: string, over: Record<string, unknown> = {}) => {
  const { payableTotal, kind = "bill", ...rest } = over;
  return createDocument(db, orgId, kind as "bill", {
    ...BASE_BILL,
    ...rest,
    ...(payableTotal ? { payable: String(payableTotal) } : {}),
  });
};
const reconcile = (orgId: string, kinds: readonly string[] = OPEN) =>
  asApp(db, orgId, (tx) =>
    reconcileDocument(tx, orgId, ARRIVING, {
      documentKinds: kinds as never,
    }),
  );
const rowOf = async (id: string) =>
  (
    await db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id))
  )[0];

describe("purchase candidates on document", () => {
  it("invoices and credit notes are on, purchases are off, and the old SQL path answers as before", async () => {
    expect(DOCUMENT_READ_KINDS).toEqual(["invoice", "credit_note"]);
    const id = await bill(orgA);
    const gated = await asApp(db, orgA, (tx) =>
      reconcileDocument(tx, orgA, ARRIVING),
    );
    expect(gated.kind).toBe("new");
    expect(JSON.stringify(gated)).not.toContain(id);
    const exp = await seedExpense(db, orgB, {
      contactVatNumber: "123456789",
      supplierInvoiceNumber: "INV-77",
      expenseDate: "2026-03-10",
      total: "100.00",
      taxAmount: "0.00",
    });
    const old = await asApp(db, orgB, (tx) =>
      reconcileDocument(tx, orgB, ARRIVING),
    );
    expect(old).toMatchObject({ kind: "link", target: { id: exp.id } });
  });

  it("links the same business to a bill as to an expense", async () => {
    const org = await seedOrg(db, "bm-same");
    const id = await bill(org);
    expect(await reconcile(org)).toMatchObject({
      kind: "link",
      target: { type: "expense", id },
    });
  });

  it("does not see another organisation's bill, even without row security", async () => {
    const other = await seedOrg(db, "bm-iso-1");
    const mine = await seedOrg(db, "bm-iso-2");
    const id = await bill(other);
    expect(await reconcile(other)).toMatchObject({ target: { id } });
    // The owner role skips row security: the query's own org scope must hold.
    const bills = (org: string) => loadBills(db, org, ARRIVING, null, OPEN);
    expect((await bills(other)).map((b) => b.id)).toEqual([id]);
    expect(await bills(mine)).toEqual([]);
    expect((await reconcile(mine)).kind).toBe("new");
  });

  it("loads only the kind the arriving document needs", async () => {
    const org = await seedOrg(db, "bm-kind");
    await bill(org, { kind: "supplier_credit" });
    expect(await loadBills(db, org, ARRIVING, null, OPEN)).toEqual([]);
    expect(await loadBills(db, org, ARRIVING, null, [])).toEqual([]);
  });

  it.each(NOT_A_CANDIDATE)("$name is not an exact match", async (c) => {
    const org = await seedOrg(db, `bm-no-${c.name.replace(/\W/g, "")}`);
    await bill(org, c.seed);
    expect((await reconcile(org)).kind).not.toBe("link");
  });

  it("reads a booked source row as booked to its bill, not to a void one", async () => {
    const org = await seedOrg(db, "bm-booked");
    const id = await bill(org);
    const row = await storedRecord(db, org, { sourceUid: "UID-1" });
    await db
      .update(inboundDocuments)
      .set({ documentId: id })
      .where(eq(inboundDocuments.id, row.id));
    const arriving = { ...ARRIVING, sourceUid: "UID-1" };
    const run = () =>
      asApp(db, org, (tx) =>
        reconcileDocument(tx, org, arriving, { documentKinds: OPEN as never }),
      );
    expect(await run()).toMatchObject({ target: { id } });
    await db
      .update(documents)
      .set({ status: "void" })
      .where(eq(documents.id, id));
    expect(await run()).not.toMatchObject({ target: { id } });
  });
});

describe("link, claim and apply on a bill", () => {
  const link = (orgId: string, row: InboundDocument, billId: string) =>
    asApp(db, orgId, (tx) =>
      linkDocumentToBill(tx, orgId, row, billId, "auto"),
    );

  it("links, claims the row once and attaches the file once", async () => {
    const id = await bill(orgA);
    const row = await storedRecord(db, orgA);
    expect(await link(orgA, row, id)).toBe(true);
    expect(await link(orgA, row, id)).toBe(true);
    const after = await rowOf(row.id);
    expect(after).toMatchObject({
      documentId: id,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
    });
    const files = await db
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.documentId, id));
    expect(files).toHaveLength(1);
    expect(files[0].provenance).toBe("original");
  });

  it("refuses another bill once the row is linked, an ignored row, and other orgs", async () => {
    const first = await bill(orgA);
    const second = await bill(orgA);
    const row = await storedRecord(db, orgA);
    expect(await link(orgA, row, first)).toBe(true);
    expect(await link(orgA, row, second)).toBe(false);
    expect((await rowOf(row.id)).documentId).toBe(first);
    const ignored = await storedRecord(db, orgA, {
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
    });
    expect(await link(orgA, ignored, second)).toBe(false);
    const foreign = await bill(orgB);
    const mine = await storedRecord(db, orgA);
    expect(await link(orgA, mine, foreign)).toBe(false);
    expect((await rowOf(mine.id)).documentId).toBeNull();
  });

  it("refuses a void bill", async () => {
    const voided = await bill(orgA, { status: "void" });
    const row = await storedRecord(db, orgA);
    expect(await link(orgA, row, voided)).toBe(false);
  });

  const fill = (orgId: string, row: InboundDocument, billId: string) =>
    asApp(db, orgId, (tx) =>
      claimAndFill(tx, orgId, row, billId, "auto", {
        documentKinds: OPEN as never,
      }),
    );

  it("claimAndFill links when amount and currency agree", async () => {
    const id = await bill(orgA);
    const row = await storedRecord(db, orgA);
    expect(await fill(orgA, row, id)).toBe("linked");
    expect((await rowOf(row.id)).documentId).toBe(id);
  });

  it.each([
    ["amount", { amount: "100.01" }],
    ["currency", { currency: "USD" }],
    ["VAT", { bookedVat: "5.00" }],
  ])("claimAndFill reports a differing %s", async (_n, over) => {
    const id = await bill(orgA);
    const row = await storedRecord(db, orgA, over);
    expect(await fill(orgA, row, id)).toBe("amount_differs");
  });

  it("claimAndFill compares the currency when the record has no amount", async () => {
    const id = await bill(orgA);
    const row = await storedRecord(db, orgA, { amount: null, currency: "USD" });
    expect(await fill(orgA, row, id)).toBe("amount_differs");
  });

  it("claimAndFill is lost for a bill of another organisation", async () => {
    const foreign = await bill(orgB);
    const row = await storedRecord(db, orgA);
    expect(await fill(orgA, row, foreign)).toBe("lost");
    expect((await rowOf(row.id)).status).toBe(
      INBOUND_DOCUMENT_STATUS.UNMATCHED,
    );
  });

  it("applyReconciled fills only the empty fields of a bill and replays by key", async () => {
    const org = await seedOrg(db, "bm-apply");
    const id = await bill(org, { notes: "kept" });
    const doc = {
      entity: "expense" as const,
      identity: ARRIVING,
      insert: async () => ({ failed: "lost" as const }),
    };
    const run = () =>
      asApp(db, org, (tx) =>
        applyReconciled(tx, org, doc, {
          idempotencyKey: "k-1",
          resolve: { kind: "link", target: { type: "expense", id } },
          fill: { description: "new text", paymentDate: "2026-03-12" },
          documentKinds: OPEN as never,
        }),
      );
    expect(await run()).toMatchObject({ kind: "linked", id });
    const [after] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    expect(after.notes).toBe("kept");
    expect(after.paidTotal).toBe("100.00");
    await db
      .update(documents)
      .set({ importIdempotencyKey: "k-2" })
      .where(eq(documents.id, id));
    expect(
      await asApp(db, org, (tx) =>
        findReplay(tx, org, "k-2", ARRIVING, undefined, OPEN as never),
      ),
    ).toBe(id);
    expect(
      await asApp(db, org, (tx) =>
        findReplay(tx, org, "k-2", ARRIVING, undefined),
      ),
    ).toBeNull();
    expect(
      await db.select().from(expenses).where(eq(expenses.orgId, org)),
    ).toHaveLength(0);
  });

  it("a fill in a closed period is refused, a plain link is not", async () => {
    const org = await seedOrg(db, "bm-closed");
    await closePeriod(db, org, "2026-01-01", "2026-12-31");
    const id = await bill(org);
    const doc = {
      entity: "expense" as const,
      identity: ARRIVING,
      insert: async () => ({ failed: "lost" as const }),
    };
    await expect(
      asApp(db, org, (tx) =>
        applyReconciled(tx, org, doc, {
          idempotencyKey: "k-3",
          resolve: { kind: "link", target: { type: "expense", id } },
          fill: { description: "x" },
          documentKinds: OPEN as never,
        }),
      ),
    ).rejects.toBeInstanceOf(PeriodClosedError);
    const row = await storedRecord(db, org);
    expect(
      await asApp(db, org, (tx) =>
        linkDocumentToBill(tx, org, row, id, "auto"),
      ),
    ).toBe(true);
    expect(
      (
        await db
          .select()
          .from(documentAttachments)
          .where(and(eq(documentAttachments.orgId, org)))
      ).length,
    ).toBe(1);
  });
});
