import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboundDocuments,
  DOCUMENT_FLAG_KIND,
  INBOUND_DOCUMENT_STATUS,
} from "@opentab/db/schema";
import { seedOrg } from "./helpers/documents-fixtures";
import { seedBill } from "./helpers/purchase-view";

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

import {
  identityFromFields,
  identityOfRow,
  reconcileDocument,
} from "@/lib/documents";
import { loadBills } from "@/lib/documents/bill-candidates";

// reconcileDocument reads candidates from the database and hands them to the
// pure `decide` (see documents-reconcile-decide.test.ts for every tier).

describe("reconcileDocument", () => {
  let teardown: () => Promise<void>;
  let orgId: string;
  let otherOrgId: string;
  let counter = 0;

  const arriving = (
    o: Partial<Parameters<typeof identityFromFields>[0]> = {},
  ) =>
    identityFromFields(
      {
        direction: "purchase",
        partyTaxId: "EL123456789",
        partyName: "Supplier SA",
        number: "TPY 0012",
        issueDate: "2026-03-10",
        currency: "EUR",
        amount: "124.00",
        bookedVat: "24.00",
        ...o,
      },
      "GR",
    );

  async function stored(
    org: string,
    fields: Partial<typeof inboundDocuments.$inferInsert> = {},
  ) {
    counter += 1;
    const [row] = await dbHolder.current
      .insert(inboundDocuments)
      .values({
        orgId: org,
        countryCode: "GR",
        kind: "invoice",
        source: "mydata_received",
        direction: "purchase",
        externalRef: `R-${counter}`,
        counterpartyTaxId: "123456789",
        counterpartyName: "Supplier SA",
        amount: "124.00",
        bookedVat: "24.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 0012",
        documentNumberNormalized: "TPY12",
        ...fields,
      })
      .returning();
    return row;
  }

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "reconcile-a");
    otherOrgId = await seedOrg(ctx.db, "reconcile-b");
  });
  afterAll(async () => teardown());

  it("links one expense of the same supplier, number and amount", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-link");
    const expense = await seedBill(dbHolder.current, org);
    expect(await reconcileDocument(dbHolder.current, org, arriving())).toEqual({
      kind: "link",
      target: { type: "expense", id: expense.id },
      via: "number_amount",
    });
  });

  it("never looks at another organisation's expense or record", async () => {
    await seedBill(dbHolder.current, otherOrgId, {
      supplierInvoiceNumber: "ISO1",
    });
    await stored(otherOrgId, { documentNumberNormalized: "ISO1" });
    expect(
      await reconcileDocument(
        dbHolder.current,
        orgId,
        arriving({ number: "ISO1" }),
      ),
    ).toEqual({ kind: "new" });
  });

  it("a sale is not decided here yet", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-sale");
    await seedBill(dbHolder.current, org);
    expect(
      await reconcileDocument(
        dbHolder.current,
        org,
        arriving({ direction: "sale" }),
      ),
    ).toEqual({ kind: "new" });
  });

  it("a booked record with the same UID links to its expense, and reviews when the amount differs", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-uid");
    const expense = await seedBill(dbHolder.current, org, {
      supplierInvoiceNumber: "OTHER",
    });
    await stored(org, {
      sourceUid: "UID-1",
      documentId: expense.id,
      status: INBOUND_DOCUMENT_STATUS.MATCHED,
    });
    expect(
      await reconcileDocument(
        dbHolder.current,
        org,
        arriving({ sourceUid: "UID-1" }),
      ),
    ).toEqual({
      kind: "link",
      target: { type: "expense", id: expense.id },
      via: "uid",
    });
    expect(
      await reconcileDocument(
        dbHolder.current,
        org,
        arriving({ sourceUid: "UID-1", amount: "130.00" }),
      ),
    ).toMatchObject({
      kind: "review",
      reason: "source_differs",
      candidates: [{ type: "expense", id: expense.id }],
    });
  });

  it("N1-5 two booked siblings with the same createdAt: the smaller id is closest, every call", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-tie");
    const at = new Date("2026-03-01T10:00:00Z");
    const made: { rowId: string; expenseId: string }[] = [];
    for (const total of ["100.00", "300.00"]) {
      const e = await seedBill(dbHolder.current, org, {
        supplierInvoiceNumber: `X-${total}`,
        total,
      });
      await dbHolder.current
        .update(documents)
        .set({ createdAt: at })
        .where(eq(documents.id, e.id));
      const row = await stored(org, {
        sourceUid: "UID-T",
        createdAt: at,
        amount: total,
        documentId: e.id,
        status: INBOUND_DOCUMENT_STATUS.MATCHED,
      });
      made.push({ rowId: row.id, expenseId: e.id });
    }
    // The booked records are read in createdAt, then id, order: the first is the oldest.
    const first = [...made].sort((a, b) => a.rowId.localeCompare(b.rowId))[0]
      .expenseId;
    for (let i = 0; i < 3; i++) {
      expect(
        await reconcileDocument(
          dbHolder.current,
          org,
          arriving({ sourceUid: "UID-T", amount: "200.00" }),
        ),
      ).toMatchObject({ candidates: [{ type: "expense", id: first }] });
    }
  });

  it("a waiting record is a candidate; an ignored one and the record itself are not", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-waiting");
    const waiting = await stored(org);
    expect(await reconcileDocument(dbHolder.current, org, arriving())).toEqual({
      kind: "link",
      target: { type: "source", id: waiting.id },
      via: "number_amount",
    });
    expect(
      await reconcileDocument(dbHolder.current, org, {
        ...identityOfRow(waiting),
        rowId: waiting.id,
      }),
    ).toEqual({ kind: "new" });

    await dbHolder.current
      .update(inboundDocuments)
      .set({ status: INBOUND_DOCUMENT_STATUS.IGNORED })
      .where(eq(inboundDocuments.orgId, org));
    expect(await reconcileDocument(dbHolder.current, org, arriving())).toEqual({
      kind: "new",
    });
  });

  it("a waiting record with an open flag is not a candidate", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-waiting-flag");
    const waiting = await stored(org);
    await dbHolder.current.insert(documentFlags).values({
      orgId: org,
      kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
      inboundDocumentId: waiting.id,
    });
    expect(await reconcileDocument(dbHolder.current, org, arriving())).toEqual({
      kind: "new",
    });
  });

  it("a waiting record that needs a person only ever gives review", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-person");
    const waiting = await stored(org, { reviewReason: "extra_charges" });
    // It has no comparable amount, so the amounts cannot agree: review.
    expect(
      await reconcileDocument(dbHolder.current, org, arriving()),
    ).toMatchObject({
      kind: "review",
      candidates: [{ type: "source", id: waiting.id }],
    });
  });

  it("a record that needs a person never links to an expense", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-person-arrives");
    const expense = await seedBill(dbHolder.current, org);
    const row = await stored(org, { reviewReason: "extra_charges" });
    expect(
      await reconcileDocument(dbHolder.current, org, identityOfRow(row)),
    ).toMatchObject({
      kind: "review",
      reason: "needs_person",
      candidates: [{ type: "expense", id: expense.id }],
    });
  });

  it("a credit note is compared with negative expenses only, unsigned", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-credit");
    await seedBill(dbHolder.current, org);
    const credit = await seedBill(dbHolder.current, org, {
      total: "-124.00",
      taxAmount: "-24.00",
    });
    const identity = arriving({ docType: "credit_note" });
    expect(await reconcileDocument(dbHolder.current, org, identity)).toEqual({
      kind: "link",
      target: { type: "expense", id: credit.id },
      via: "number_amount",
    });
  });

  it("a pending item of the same batch is a candidate", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-pending");
    expect(
      await reconcileDocument(dbHolder.current, org, arriving(), {
        pending: [arriving()],
      }),
    ).toEqual({
      kind: "link",
      target: { type: "pending", index: 0 },
      via: "number_amount",
    });
  });

  it("a document without a tax ID loads only expenses within a week", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-load-notax");
    const near = await seedBill(dbHolder.current, org, {
      expenseDate: "2026-03-08",
    });
    await seedBill(dbHolder.current, org, { expenseDate: "2026-02-01" });
    const nearNoTaxId = await seedBill(dbHolder.current, org, {
      contactVatNumber: null,
      expenseDate: "2026-03-12",
    });
    await seedBill(dbHolder.current, org, {
      contactVatNumber: null,
      expenseDate: "2026-02-02",
    });
    const rows = await loadBills(
      dbHolder.current,
      org,
      arriving({ partyTaxId: "" }),
      "GR",
    );
    expect(rows.map((e) => e.id).sort()).toEqual(
      [near.id, nearNoTaxId.id].sort(),
    );
  });

  it("a document with a tax ID loads the same supplier within 90 days plus anything within a week", async () => {
    const org = await seedOrg(dbHolder.current, "reconcile-load-taxid");
    const same = await seedBill(dbHolder.current, org, {
      expenseDate: "2026-02-01",
    });
    await seedBill(dbHolder.current, org, { expenseDate: "2025-11-01" });
    const nearOther = await seedBill(dbHolder.current, org, {
      contactVatNumber: "987654321",
      expenseDate: "2026-03-12",
    });
    await seedBill(dbHolder.current, org, {
      contactVatNumber: "987654321",
      expenseDate: "2026-02-01",
    });
    const nearNoTaxId = await seedBill(dbHolder.current, org, {
      contactVatNumber: null,
      expenseDate: "2026-03-11",
    });
    await seedBill(dbHolder.current, org, {
      contactVatNumber: null,
      expenseDate: "2026-02-02",
    });
    const rows = await loadBills(dbHolder.current, org, arriving(), "GR");
    expect(rows.map((e) => e.id).sort()).toEqual(
      [same.id, nearOther.id, nearNoTaxId.id].sort(),
    );
  });
});
