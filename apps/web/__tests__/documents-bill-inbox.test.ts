import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import {
  documentAttachments,
  documentFlags,
  documents,
  inboundDocuments,
  INBOUND_DOCUMENT_STATUS,
  payments,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { serialReentrantLock } from "./helpers/org-lock-stub";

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
  withOrgLock: serialReentrantLock(),
}));

import { createBill, createDocument } from "@/lib/books";
import {
  getInboxDraft,
  matchingBill,
  saveBillForInboxItem,
  waitingItemOfFile,
  type InboxBillInput,
} from "@/lib/documents";

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
  dbHolder.current = db;
});
afterAll(async () => {
  await teardown();
});

let n = 0;

/** A file nobody could read, waiting in the inbox of a new organisation. */
async function waiting(
  slug: string,
  over: Partial<typeof inboundDocuments.$inferInsert> = {},
) {
  const org = await seedOrg(db, slug);
  n += 1;
  const [row] = await db
    .insert(inboundDocuments)
    .values({
      orgId: org,
      direction: "purchase",
      countryCode: "GR",
      kind: "invoice",
      source: "mailbox",
      externalRef: `inbox-${n}`,
      fileName: `scan-${n}.pdf`,
      mimeType: "application/pdf",
      fileSize: 10,
      filePath: `${org}/sources/${n}.pdf`,
      contentSha256: String(n).padStart(64, "a"),
      rawPayloadJson: { read: { state: "failed" } },
      ...over,
    })
    .returning();
  return { org, row };
}

const typed = (
  orgId: string,
  over: Partial<InboxBillInput> & { price?: string; name?: string } = {},
): InboxBillInput => {
  const { price = "124.00", name = "Acme", ...input } = over;
  return {
    attemptId: "a1",
    total: price,
    ...input,
    document: {
      orgId,
      kind: "bill",
      origin: "mailbox",
      counterpartyName: name,
      issueDate: "2026-12-14",
      currencyCode: "EUR",
      content: {
        mode: "computed",
        lines: [{ name, quantity: "1", unitPrice: price, taxes: [] }],
      },
      ...input.document,
    },
  };
};

const billsOf = (orgId: string) =>
  db.select().from(documents).where(eq(documents.orgId, orgId));
const rowOf = async (id: string) =>
  (
    await db.select().from(inboundDocuments).where(eq(inboundDocuments.id, id))
  )[0];

describe("a bill typed for a file in the inbox", () => {
  it("books the bill with the file and takes the item off (B77)", async () => {
    const { org, row } = await waiting("in-save");

    const first = await saveBillForInboxItem(db, org, row.id, typed(org));
    const again = await saveBillForInboxItem(db, org, row.id, typed(org));

    expect(first.kind).toBe("saved");
    expect(again).toEqual(first);
    const bills = await billsOf(org);
    expect(bills).toMatchObject([
      { payableTotal: "124.00", paidTotal: "0.00", status: "booked" },
    ]);
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      documentId: bills[0].id,
      linkMethod: "entered",
    });
    expect(
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, bills[0].id)),
    ).toHaveLength(1);
  });

  it("answers another person with the bill (B77)", async () => {
    const { org, row } = await waiting("in-two");
    const first = await saveBillForInboxItem(db, org, row.id, typed(org));
    const second = await saveBillForInboxItem(
      db,
      org,
      row.id,
      typed(org, { attemptId: "b1" }),
    );
    expect(second).toEqual({
      kind: "booked",
      id: (first as { id: string }).id,
      own: true,
    });
    expect(await billsOf(org)).toHaveLength(1);
  });

  it("is paid on the date the person gives", async () => {
    const { org, row } = await waiting("in-paid");
    await saveBillForInboxItem(
      db,
      org,
      row.id,
      typed(org, { paidOn: "2026-12-15" }),
    );
    expect(
      await db.select().from(payments).where(eq(payments.orgId, org)),
    ).toMatchObject([{ amount: "124.00", origin: "manual" }]);
  });

  it("takes an item set aside as no invoice, on the person's word (B79)", async () => {
    const { org, row } = await waiting("in-notinvoice", {
      status: INBOUND_DOCUMENT_STATUS.IGNORED,
      ignoreReason: "not_invoice",
    });
    const out = await saveBillForInboxItem(db, org, row.id, typed(org));
    expect(out.kind).toBe("saved");
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      ignoreReason: null,
    });
  });

  it.each([
    ["no supplier, though paid", { name: "", paidOn: "2026-12-15" }],
    ["a total of 0.00", { price: "0.00" }],
  ])("is refused with %s, and nothing changes (B76, B78)", async (_, over) => {
    const { org, row } = await waiting(`in-refused-${n}`);
    await expect(
      saveBillForInboxItem(db, org, row.id, typed(org, over)),
    ).rejects.toMatchObject({ name: "InvalidContentError" });
    expect(await billsOf(org)).toHaveLength(0);
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      documentId: null,
    });
    expect(
      await db.select().from(payments).where(eq(payments.orgId, org)),
    ).toHaveLength(0);
  });

  it("asks for the file again when it is gone (B92)", async () => {
    const { org, row } = await waiting("in-gone", { filePath: null });
    expect(await saveBillForInboxItem(db, org, row.id, typed(org))).toEqual({
      kind: "file_gone",
    });
    expect(await billsOf(org)).toHaveLength(0);
  });

  it("names the bill that already stands for this purchase (B93)", async () => {
    const { org, row } = await waiting("in-booked");
    const held = await db.transaction((tx) =>
      createBill(tx, { document: typed(org).document }),
    );
    expect(await saveBillForInboxItem(db, org, row.id, typed(org))).toEqual({
      kind: "booked",
      id: held.id,
    });
    expect(await billsOf(org)).toHaveLength(1);
    expect((await rowOf(row.id)).documentId).toBeNull();

    const anyway = await saveBillForInboxItem(
      db,
      org,
      row.id,
      typed(org, { isNew: true }),
    );
    expect(anyway.kind).toBe("saved");
    expect(await billsOf(org)).toHaveLength(2);
  });

  it("closes the card about the item", async () => {
    const { org, row } = await waiting("in-card");
    await db.insert(documentFlags).values({
      orgId: org,
      kind: "ambiguous",
      inboundDocumentId: row.id,
    });
    await saveBillForInboxItem(db, org, row.id, typed(org));
    expect(
      await db.select().from(documentFlags).where(eq(documentFlags.orgId, org)),
    ).toMatchObject([{ status: "resolved" }]);
  });

  it("never books a half-read credit note of 62.00 as a bill", async () => {
    const { org, row } = await waiting("in-credit", {
      kind: "credit_note",
      rawPayloadJson: { read: { state: "incomplete", total: "62.00" } },
    });

    expect(await getInboxDraft(db, org, row.id)).toMatchObject({
      creditNote: true,
      total: "62.00",
    });
    expect(
      await saveBillForInboxItem(
        db,
        org,
        row.id,
        typed(org, { price: "62.00" }),
      ),
    ).toEqual({ kind: "credit_note" });
    expect(await billsOf(org)).toHaveLength(0);
    // Its file waits for the supplier credit form.
    expect(await waitingItemOfFile(db, org, row.contentSha256!)).toEqual({
      id: row.id,
      creditNote: true,
    });
  });

  it("books a 62.00 credit note as a supplier credit with its file", async () => {
    const half = {
      kind: "credit_note" as const,
      contentSha256: "d".repeat(64),
      rawPayloadJson: { read: { state: "incomplete", total: "62.00" } },
    };
    const { org, row } = await waiting("in-credit-save", half);
    const theirs = await waiting("in-credit-theirs", half);
    const input = typed(org, { price: "62.00" });
    const credit: InboxBillInput = {
      ...input,
      document: { ...input.document, kind: "supplier_credit" },
    };

    const out = await saveBillForInboxItem(db, org, row.id, credit);
    const again = await saveBillForInboxItem(db, org, row.id, credit);

    const [made] = await billsOf(org);
    expect(out).toEqual({ kind: "saved", id: made.id });
    expect(again).toEqual(out);
    expect(made).toMatchObject({
      kind: "supplier_credit",
      payableTotal: "62.00",
    });
    expect(await rowOf(row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
      documentId: made.id,
    });
    expect(
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.documentId, made.id)),
    ).toHaveLength(1);
    expect(await rowOf(theirs.row.id)).toMatchObject({
      status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      documentId: null,
    });
    expect(await billsOf(theirs.org)).toHaveLength(0);
  });

  it("tells a US supplier's number from the same digits without a country", async () => {
    const { org, row } = await waiting("in-us");
    const from = (over: object) =>
      typed(org, {
        price: "200.00",
        document: {
          number: "A7",
          counterpartyTaxId: "123456789",
          ...over,
        } as never,
      });
    const held = await db.transaction((tx) =>
      createBill(tx, {
        document: from({ counterpartyCountry: "US" }).document,
      }),
    );

    expect(
      await saveBillForInboxItem(
        db,
        org,
        row.id,
        from({ counterpartyCountry: "US" }),
      ),
    ).toMatchObject({ kind: "booked", id: held.id });
  });

  it("compares a supplier credit with credits, not with bills", async () => {
    const { org } = await waiting("in-credit-match");
    const credit = {
      ...typed(org, { price: "62.00" }).document,
      kind: "supplier_credit",
      number: "CN1",
    } as InboxBillInput["document"];
    const held = await createDocument(db, { ...credit, status: "booked" });

    expect(
      await matchingBill(db, org, crypto.randomUUID(), {
        document: credit,
        total: "62.00",
      }),
    ).toBe(held.id);
  });

  it("does not see the item of another organisation", async () => {
    const { row } = await waiting("in-mine");
    const { org } = await waiting("in-theirs");
    expect(await saveBillForInboxItem(db, org, row.id, typed(org))).toEqual({
      kind: "not_found",
    });
  });
});
