import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { asApp, createDocument } from "./books/writer-fixtures";
import { seedExpense, seedFlag, seedOrg } from "./helpers/documents-fixtures";
import { seedSaleDocument } from "./helpers/sale-document-fixtures";
import { BASE_BILL, storedRecord } from "./helpers/bill-matching-fixtures";

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { current: null as unknown as TestDatabase },
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
// PGlite has one connection: no advisory lock (the race tests use the real one).
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

import { claimAndFill } from "@/lib/documents/claim";
import { billReplay } from "@/lib/documents/bill-candidates";
import { createFlag } from "@/lib/documents/create-flag";
import { identityFromFields } from "@/lib/documents/identity";
import { linkDocumentToInvoice } from "@/lib/documents/link";
import { reconcileDocument } from "@/lib/documents/reconcile";
import { raiseSuggestion } from "@/lib/documents/suggest";

const OPEN = ["bill", "supplier_credit"] as const;
const SALES = ["invoice", "credit_note"] as const;
let db: TestDatabase;
let teardown: () => Promise<void>;
let n = 0;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => teardown());

/** Two organisations: `a` does the work, `b` holds look-alikes that must never show. */
async function twoOrgs() {
  n += 1;
  return {
    a: await seedOrg(db, `mf-a-${n}`),
    b: await seedOrg(db, `mf-b-${n}`),
  };
}
const bill = (org: string, over: Record<string, unknown> = {}) => {
  const { kind = "bill", ...rest } = over;
  return createDocument(db, org, kind as "bill", { ...BASE_BILL, ...rest });
};
const rowOf = async (id: string) =>
  (
    await db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id))
  )[0];

describe("O-5: claimRow on bills", () => {
  it("an open flag on the record stops the claim; closing it with the claim links", async () => {
    const { a, b } = await twoOrgs();
    const id = await bill(a);
    await bill(b);
    const row = await storedRecord(db, a);
    const flag = await seedFlag(db, a, { inboundDocumentId: row.id });
    const run = (closeFlagId?: string) =>
      asApp(db, a, (tx) =>
        claimAndFill(tx, a, row, id, "number_amount", {
          documentKinds: OPEN,
          closeFlagId,
        }),
      );
    expect(await run()).toBe("lost");
    expect((await rowOf(row.id)).documentId).toBeNull();
    expect(await run(flag.id)).toBe("linked");
    expect((await rowOf(row.id)).documentId).toBe(id);
    const [closed] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(closed.status).toBe(DOCUMENT_FLAG_STATUS.RESOLVED);
  });

  it("fills a supplier credit: the record is unsigned, the bill negative", async () => {
    const { a } = await twoOrgs();
    const id = await bill(a, { kind: "supplier_credit", payable: "50.00" });
    const row = await storedRecord(db, a, {
      kind: "credit_note",
      amount: "50.00",
    });
    const result = await asApp(db, a, (tx) =>
      claimAndFill(tx, a, row, id, "number_amount", { documentKinds: OPEN }),
    );
    expect(result).toBe("linked");
    expect((await rowOf(row.id)).documentId).toBe(id);
  });
});

describe("O-5: replay by row", () => {
  it("is the bill only while the row is linked to it", async () => {
    const { a, b } = await twoOrgs();
    const id = await bill(a);
    await db
      .update(documents)
      .set({ importIdempotencyKey: "replay-key" })
      .where(eq(documents.id, id));
    const row = await storedRecord(db, a);
    const foreign = await storedRecord(db, b);
    const identity = (rowId: string) => ({
      ...identityFromFields({ direction: "purchase" }),
      rowId,
    });
    const replay = (rowId: string, org = a) =>
      asApp(db, org, (tx) =>
        billReplay(tx, org, "replay-key", identity(rowId), OPEN),
      );
    expect(await replay(row.id)).toBeNull();
    await db
      .update(inboundDocuments)
      .set({ documentId: id, status: INBOUND_DOCUMENT_STATUS.MATCHED })
      .where(eq(inboundDocuments.id, row.id));
    expect(await replay(row.id)).toBe(id);
    // Another organisation's record is nobody's replay, and its key finds nothing.
    expect(await replay(foreign.id, b)).toBeNull();
  });
});

const saleIdentity = (over: Record<string, unknown> = {}) =>
  identityFromFields({
    direction: "sale",
    partyTaxId: "987654321",
    partyName: "Fictional Client",
    number: "A 0040",
    issueDate: "2026-03-10",
    currency: "EUR",
    amount: "124.00",
    bookedVat: "24.00",
    ...over,
  });
const reconcileSale = (org: string, identity = saleIdentity()) =>
  asApp(db, org, (tx) =>
    reconcileDocument(tx, org, identity, { documentKinds: SALES as never }),
  );

describe("O-5: a sale candidate with withholding", () => {
  it("links by its gross total, before withholding", async () => {
    const { a, b } = await twoOrgs();
    const id = await seedSaleDocument(db, a, {
      withholdingTotal: "20.00",
      payableTotal: "104.00",
    });
    await seedSaleDocument(db, b);
    const decision = await reconcileSale(a);
    expect(decision).toMatchObject({ kind: "link", target: { id } });
    // 104.00 (what is left to pay) is not the sale's amount.
    expect(
      (await reconcileSale(a, saleIdentity({ amount: "104.00" }))).kind,
    ).not.toBe("link");
  });
});

describe("O-5: siblings of a UID booked to a document", () => {
  const sibling = async (org: string, documentId: string, uid: string) => {
    const row = await storedRecord(db, org, {
      sourceUid: uid,
      direction: "sale",
    });
    await db
      .update(inboundDocuments)
      .set({ documentId, status: INBOUND_DOCUMENT_STATUS.MATCHED })
      .where(eq(inboundDocuments.id, row.id));
    return row.id;
  };

  it("a record booked to a void bill is no sibling of a purchase", async () => {
    const { a, b } = await twoOrgs();
    const voided = await bill(a, { status: "void" });
    const live = await bill(b);
    const mine = await storedRecord(db, a, { sourceUid: "UID-V" });
    const theirs = await storedRecord(db, b, { sourceUid: "UID-V" });
    await db
      .update(inboundDocuments)
      .set({ documentId: voided, status: INBOUND_DOCUMENT_STATUS.MATCHED })
      .where(eq(inboundDocuments.id, mine.id));
    await db
      .update(inboundDocuments)
      .set({ documentId: live, status: INBOUND_DOCUMENT_STATUS.MATCHED })
      .where(eq(inboundDocuments.id, theirs.id));
    const identity = identityFromFields({
      direction: "purchase",
      sourceUid: "UID-V",
    });
    const seen = JSON.stringify(
      await asApp(db, a, (tx) =>
        reconcileDocument(tx, a, identity, { documentKinds: OPEN as never }),
      ),
    );
    expect(seen).not.toContain(voided);
    expect(seen).not.toContain(live);
  });

  it("a record booked to a bill is no sibling of a sale", async () => {
    const { a } = await twoOrgs();
    const billId = await bill(a);
    await sibling(a, billId, "UID-K");
    const decision = await reconcileSale(
      a,
      saleIdentity({ number: "Z 9", sourceUid: "UID-K" }),
    );
    expect(JSON.stringify(decision)).not.toContain(billId);
  });

  it("a record booked to a void sale is a cancellation", async () => {
    const { a, b } = await twoOrgs();
    const voided = await seedSaleDocument(db, a, { status: "void" });
    await seedSaleDocument(db, b);
    await sibling(a, voided, "UID-S");
    const decision = await reconcileSale(
      a,
      saleIdentity({ number: "Z 9", sourceUid: "UID-S" }),
    );
    expect(JSON.stringify(decision)).toContain(voided);
    expect(JSON.stringify(decision)).toContain("cancelled");
  });
});

describe("O-5: loadWaiting and documentId", () => {
  it("a record already on a bill is not waiting for one, while the gate is open", async () => {
    const { a, b } = await twoOrgs();
    const id = await bill(a);
    const waiting = await storedRecord(db, a, {
      documentNumber: "W-1",
      documentNumberNormalized: "W1",
    });
    const onBill = await storedRecord(db, a, {
      documentNumber: "W-1",
      documentNumberNormalized: "W1",
    });
    await db
      .update(inboundDocuments)
      .set({ documentId: id })
      .where(eq(inboundDocuments.id, onBill.id));
    await storedRecord(db, b, {
      documentNumber: "W-1",
      documentNumberNormalized: "W1",
    });
    const arriving = {
      ...identityFromFields({
        direction: "purchase",
        partyTaxId: "123456789",
        number: "W-1",
        issueDate: "2026-03-10",
        currency: "EUR",
        amount: "100.00",
        bookedVat: "0.00",
      }),
    };
    const seen = async (kinds: readonly string[]) =>
      JSON.stringify(
        await asApp(db, a, (tx) =>
          reconcileDocument(tx, a, arriving, { documentKinds: kinds as never }),
        ),
      );
    const open = await seen(OPEN);
    expect(open).toContain(waiting.id);
    expect(open).not.toContain(onBill.id);
    // Gate shut: the column is not read, as on main.
    expect(await seen([])).toContain(onBill.id);
  });
});

describe("O-5: a card on a supplier credit", () => {
  it("shows the VAT with the sign of the total", async () => {
    const { a, b } = await twoOrgs();
    const id = await bill(a, {
      kind: "supplier_credit",
      payable: "124.00",
      lineNetTotal: "100.00",
      taxExclusiveTotal: "100.00",
      vatTotal: "24.00",
    });
    await bill(b, {
      kind: "supplier_credit",
      payable: "1.00",
    });
    const row = await storedRecord(db, a, {
      kind: "credit_note",
      amount: "124.00",
    });
    const flagId = await createFlag(
      db,
      a,
      DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      { type: "expense", id, document: true },
      { id: row.id, amount: "-124.00" },
    );
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flagId));
    expect(flag.detailJson).toMatchObject({
      canonicalAmount: "-124.00",
      canonicalVat: "-24.00",
    });
  });

  it("a suggestion names the signed total of the older bill", async () => {
    const { a, b } = await twoOrgs();
    const older = await bill(a, { kind: "supplier_credit", payable: "50.00" });
    const draft = await seedExpense(db, a, {});
    await bill(b, { kind: "supplier_credit", payable: "7.00" });
    await asApp(db, a, (tx) =>
      raiseSuggestion(
        tx,
        a,
        { rowId: null, amount: "-50.00" },
        draft.id,
        older,
        true,
      ),
    );
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.relatedDocumentId, older));
    expect(flag.detailJson).toMatchObject({ canonicalAmount: "-50.00" });
  });
});

describe("O-5: a deleted sale at link", () => {
  it("links nothing and leaves the record unmatched", async () => {
    const { a, b } = await twoOrgs();
    const id = await seedSaleDocument(db, a, {
      status: "draft",
      deletedAt: new Date(),
    });
    await seedSaleDocument(db, b);
    const row = await storedRecord(db, a, { direction: "sale" });
    const result = await asApp(db, a, (tx) =>
      linkDocumentToInvoice(
        tx,
        a,
        row.id,
        id,
        "number_amount",
        undefined,
        SALES,
      ),
    );
    expect(result).toBe("lost");
    expect(await rowOf(row.id)).toMatchObject({
      documentId: null,
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
    });
  });
});
