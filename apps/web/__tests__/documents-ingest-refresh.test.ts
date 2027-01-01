import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  documents,
  inboxItems,
  INBOX_ITEM_STATUS,
  DOCUMENT_FLAG_KIND,
  DOCUMENT_FLAG_STATUS,
} from "@opentab/db/schema";
import { seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

const { dbHolder, files } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
}));

// PGlite has one connection, so the real advisory lock is not available. The
// stand-in is re-entrant, like the real one: the engine takes the turn again.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (await import("./helpers/org-lock-stub")).serialReentrantLock(),
}));

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (key, bytes) => files.set(key, bytes),
    {
      getFile: vi.fn(async (key: string) => files.get(key)),
      deleteStoredFile: vi.fn(async (key: string) => {
        files.delete(key);
      }),
    },
  ),
);

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, refreshStoredRow } from "@/lib/inbox";
import { repairableRows } from "@/lib/country/providers/gr/integrations/mydata/inbound/repair-filter";
import { emptyCursor } from "@/lib/country/providers/gr/integrations/mydata/inbound/cursor";
import { claimRow } from "@/lib/inbox/claim";
import { invoice } from "./helpers/mydata-sync-fixtures";
import { fillMissingVat } from "@/lib/country/providers/gr/integrations/mydata/inbound/fill-vat";
import { db } from "@/lib/db";

describe("ingest of a myDATA record read again", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "refresh-a");
  });

  afterAll(async () => {
    await teardown();
  });

  const row = async (id: string) =>
    (
      await dbHolder.current
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, id))
    )[0]!;

  it("refreshes the source columns, the amount and the review reason of an unlinked row", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-1",
        amount: "224.00",
        sourceGrossAmount: "224.00",
        reviewReason: "base_differs",
        documentNumber: "DOC-1",
        counterpartyTaxId: "EL123456789",
      }),
    );

    const second = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-1",
        amount: "100.00",
        sourceGrossAmount: "224.00",
        selfAssessedVat: "24.00",
        bookedVat: "0.00",
        documentNumber: "DOC-1",
        counterpartyTaxId: "EL123456789",
      }),
    );

    expect(second.kind).toBe("duplicate");
    const stored = await row(first.inboxItemId);
    expect(stored.amount).toBe("100.00");
    expect(stored.sourceGrossAmount).toBe("224.00");
    expect(stored.selfAssessedVat).toBe("24.00");
    expect(stored.bookedVat).toBe("0.00");
    expect(stored.reviewReason).toBeNull();
    // The card of the old reading is closed and the row is settled again.
    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.inboxItemId, first.inboxItemId));
    expect(flags.filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN)).toEqual(
      [],
    );
    expect(stored.documentId).not.toBeNull();
  });

  it("keeps the payload's facts up to date, and keeps those a read does not state", async () => {
    const read = (facts: Partial<Parameters<typeof sourceRecord>[0]>) =>
      ingestSourceRecord(
        orgId,
        sourceRecord({
          source: "mydata_received",
          externalRef: "REF-FACTS",
          amount: "10.00",
          documentNumber: "F-1",
          ...facts,
        }),
      );
    const first = await read({ paidOnSpot: true });
    const facts = async () => {
      const { paidOnSpot, creditParkReason } = await row(first.inboxItemId);
      return { paidOnSpot, creditParkReason };
    };
    expect(await facts()).toEqual({
      paidOnSpot: true,
      creditParkReason: null,
    });

    await read({ paidOnSpot: false, creditParkReason: "totals" });
    const stated = { paidOnSpot: false, creditParkReason: "totals" };
    expect(await facts()).toEqual(stated);

    await read({});
    expect(await facts()).toEqual(stated);

    await read({ paidOnSpot: null, creditParkReason: null });
    expect(await facts()).toEqual({
      paidOnSpot: null,
      creditParkReason: null,
    });
  });

  it("refreshes the identity columns and the purchase counterparty of a stored row", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        externalRef: "REF-ID-1",
        amount: "50.00",
        documentNumber: "ID-1",
        counterpartyTaxId: "EL999999999",
        counterpartyName: "My Business",
      }),
    );
    // The row as an older reader stored it: no identity columns, the wrong
    // party, a sale by the backfill's default of a missing payload.
    await dbHolder.current
      .update(inboxItems)
      .set({
        sourceUid: null,
        withheldAmount: null,
        bareNumber: null,
        direction: "sale",
        kind: "invoice",
      })
      .where(eq(inboxItems.id, first.inboxItemId));

    await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        externalRef: "REF-ID-1",
        amount: "50.00",
        documentNumber: "ID-1",
        direction: "purchase",
        sourceUid: "UID-ID-1",
        withheldAmount: "5.00",
        bareNumber: "1",
        counterpartyTaxId: "EL123456789",
        counterpartyName: "Real Issuer SA",
      }),
    );

    const stored = await row(first.inboxItemId);
    expect(stored).toMatchObject({
      sourceUid: "UID-ID-1",
      withheldAmount: "5.00",
      bareNumber: "1",
      direction: "purchase",
      kind: "bill",
      counterpartyName: "Real Issuer SA",
      counterpartyTaxId: "123456789",
    });
  });

  it("refreshes the figures of a linked row and leaves its expense alone", async () => {
    const expense = await seedBill(dbHolder.current, orgId, {
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      supplierInvoiceNumber: "REF2",
      contactVatNumber: "123456789",
    });

    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-2",
        amount: "124.00",
        documentNumber: "REF2",
        counterpartyTaxId: "EL123456789",
      }),
    );
    const rowAfterFirst = await row(first.inboxItemId);
    expect(rowAfterFirst.documentId).toBe(expense.id);

    await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-2",
        amount: "999.00",
        sourceGrossAmount: "124.00",
        selfAssessedVat: "0.00",
        bookedVat: "24.00",
        documentNumber: "REF2",
        counterpartyTaxId: "EL123456789",
      }),
    );

    const rowAfterSecond = await row(first.inboxItemId);
    expect(rowAfterSecond.bookedVat).toBe("24.00");
    expect(rowAfterSecond.sourceGrossAmount).toBe("124.00");
    // The row stores what the source states now; the expense keeps its own.
    expect(rowAfterSecond.amount).toBe("999.00");
    expect(rowAfterSecond.documentId).toBe(expense.id);

    const storedExpense = (await purchasesOf(dbHolder.current, orgId)).find(
      (b) => b.id === expense.id,
    );
    expect(storedExpense).toMatchObject({
      total: "124.00",
      taxAmount: "24.00",
    });
  });

  it("does not touch a mailbox record read again", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mailbox",
        externalRef: "MB-1",
        amount: "50.00",
        sourceGrossAmount: "50.00",
      }),
    );

    await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mailbox",
        externalRef: "MB-1",
        amount: "70.00",
      }),
    );

    const stored = await row(first.inboxItemId);
    expect(stored.amount).toBe("50.00");
    expect(stored.sourceGrossAmount).toBe("50.00");
  });

  it("does not refresh another organisation's row", async () => {
    const orgB = await seedOrg(dbHolder.current, "refresh-b");
    const record = (gross: string) =>
      sourceRecord({
        source: "mydata_received",
        externalRef: "ORG-X",
        amount: gross,
        sourceGrossAmount: gross,
      });

    await ingestSourceRecord(orgId, record("10.00"));
    await ingestSourceRecord(orgB, record("20.00"));
    await ingestSourceRecord(orgB, record("30.00"));

    const [orgARow] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(
        and(eq(inboxItems.orgId, orgId), eq(inboxItems.externalRef, "ORG-X")),
      );
    expect(orgARow!.sourceGrossAmount).toBe("10.00");
  });

  it("gives a clean unlinked row a source_review card when a re-read brings a review reason", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-CLEAN",
        amount: "100.00",
        documentNumber: "DOC-CLEAN",
        counterpartyTaxId: "EL123456789",
      }),
      { manualOnly: true },
    );

    const afterFirst = await row(first.inboxItemId);
    expect(afterFirst.documentId).toBeNull();
    expect(afterFirst.reviewReason).toBeNull();

    const second = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-CLEAN",
        amount: "224.00",
        reviewReason: "base_differs",
        documentNumber: "DOC-CLEAN",
        counterpartyTaxId: "EL123456789",
      }),
      { manualOnly: true },
    );

    expect(second.kind).toBe("duplicate");

    const flags = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.inboxItemId, first.inboxItemId),
          eq(documentFlags.orgId, orgId),
        ),
      );
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe(DOCUMENT_FLAG_KIND.SOURCE_REVIEW);
    expect(flags[0]!.status).toBe(DOCUMENT_FLAG_STATUS.OPEN);

    const stored = await row(first.inboxItemId);
    expect(stored.amount).toBe("224.00");
    expect(stored.reviewReason).toBe("base_differs");
  });

  it("refreshStoredRow of another organisation changes nothing", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "ORG-DIRECT",
        amount: "10.00",
        sourceGrossAmount: "10.00",
      }),
      { manualOnly: true },
    );

    const orgB = await seedOrg(dbHolder.current, "refresh-direct-b");

    const before = await row(first.inboxItemId);

    await refreshStoredRow(orgB, first.inboxItemId, {
      source: "mydata_received",
      direction: "purchase",
      amount: "99.00",
      sourceGrossAmount: "99.00",
      selfAssessedVat: "5.00",
      bookedVat: "5.00",
      reviewReason: "base_differs",
    });

    const after = await row(first.inboxItemId);
    expect(after).toEqual(before);
  });

  it("claimRow refuses a row that has a review reason", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "CLAIM-REVIEW",
        amount: "224.00",
        reviewReason: "base_differs",
      }),
    );

    await dbHolder.current
      .update(documentFlags)
      .set({ status: DOCUMENT_FLAG_STATUS.RESOLVED })
      .where(eq(documentFlags.inboxItemId, first.inboxItemId));

    const claimed = await db.transaction((tx) =>
      claimRow(tx, orgId, first.inboxItemId),
    );
    expect(claimed).toBe(false);

    await dbHolder.current
      .update(inboxItems)
      .set({ reviewReason: null })
      .where(eq(inboxItems.id, first.inboxItemId));

    const claimedAfter = await db.transaction((tx) =>
      claimRow(tx, orgId, first.inboxItemId),
    );
    expect(claimedAfter).toBe(true);
  });

  it("deletes the open flags a sync raised and keeps a person's decided ones when the amount changes", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-DEL",
        amount: "100.00",
        documentNumber: "DOC-DEL",
        counterpartyTaxId: "EL123456789",
      }),
      { manualOnly: true },
    );
    const forRow = and(
      eq(documentFlags.orgId, orgId),
      eq(documentFlags.inboxItemId, first.inboxItemId),
    );
    await dbHolder.current.insert(documentFlags).values([
      {
        orgId,
        inboxItemId: first.inboxItemId,
        detailJson: {},
        kind: DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE,
        status: DOCUMENT_FLAG_STATUS.OPEN,
      },
      {
        orgId,
        inboxItemId: first.inboxItemId,
        detailJson: {},
        kind: DOCUMENT_FLAG_KIND.NUMBER_CONFLICT,
        status: DOCUMENT_FLAG_STATUS.OPEN,
      },
      {
        orgId,
        inboxItemId: first.inboxItemId,
        detailJson: {},
        kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
        status: DOCUMENT_FLAG_STATUS.DISMISSED,
      },
    ]);
    const before = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(forRow);
    const openIds = before
      .filter((f) => f.status === DOCUMENT_FLAG_STATUS.OPEN)
      .map((f) => f.id);
    expect(openIds.length).toBeGreaterThanOrEqual(2);

    await refreshStoredRow(
      orgId,
      first.inboxItemId,
      {
        source: "mydata_received",
        direction: "purchase",
        amount: "150.00",
        sourceGrossAmount: "150.00",
      },
      { manualOnly: true },
    );

    const after = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(forRow);
    for (const id of openIds)
      expect(after.some((f) => f.id === id)).toBe(false);
    const dismissed = after.filter(
      (f) => f.kind === DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
    );
    expect(dismissed).toHaveLength(1);
    expect(dismissed[0]!.status).toBe(DOCUMENT_FLAG_STATUS.DISMISSED);
  });

  it("gives one open amount_mismatch card at the new figure when a re-read changes the amount", async () => {
    await seedBill(dbHolder.current, orgId, {
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      supplierInvoiceNumber: "MIS-1",
      contactVatNumber: "123456789",
    });
    const record = (amount: string) =>
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-MIS",
        amount,
        documentNumber: "MIS-1",
        counterpartyTaxId: "EL123456789",
      });
    const first = await ingestSourceRecord(orgId, record("130.00"));
    const flagsOf = () =>
      dbHolder.current
        .select()
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.inboxItemId, first.inboxItemId),
          ),
        );
    const opened = await flagsOf();
    expect(opened.map((f) => [f.kind, f.status])).toEqual([
      [DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH, DOCUMENT_FLAG_STATUS.OPEN],
    ]);

    await ingestSourceRecord(orgId, record("131.00"));

    const after = await flagsOf();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      kind: DOCUMENT_FLAG_KIND.AMOUNT_MISMATCH,
      status: DOCUMENT_FLAG_STATUS.OPEN,
    });
    expect(JSON.stringify(after[0]!.detailJson)).toContain("131");
  });

  it("repairableRows picks up a row whose flags were deleted but never settled", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "REF-CRASH",
        amount: "100.00",
        reviewReason: "base_differs",
        rawPayload: { invoiceHeader: { invoiceType: "1.1" } },
      }),
    );
    const repairable = async () =>
      (
        await dbHolder.current
          .select({ id: inboxItems.id })
          .from(inboxItems)
          .where(
            repairableRows(
              orgId,
              "received",
              emptyCursor("2026-01-01", "production", "acct"),
            ),
          )
      ).map((r) => r.id);
    expect(await repairable()).not.toContain(first.inboxItemId);

    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.inboxItemId, first.inboxItemId));

    expect(await repairable()).toContain(first.inboxItemId);
  });

  it("repairableRows leaves a sale without a currency alone", async () => {
    const sale = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        externalRef: "REF-NO-CURRENCY",
        amount: "100.00",
        rawPayload: { invoiceHeader: { invoiceType: "1.1" } },
      }),
    );
    const id = sale.inboxItemId;
    await dbHolder.current
      .delete(documentFlags)
      .where(eq(documentFlags.inboxItemId, id));
    const repairableWith = async (currency: string | null) => {
      await dbHolder.current
        .update(inboxItems)
        .set({
          currency,
          status: INBOX_ITEM_STATUS.UNMATCHED,
          documentId: null,
        })
        .where(eq(inboxItems.id, id));
      const rows = await dbHolder.current
        .select({ id: inboxItems.id })
        .from(inboxItems)
        .where(
          repairableRows(
            orgId,
            "transmitted",
            emptyCursor("2026-01-01", "production", "acct"),
          ),
        );
      return rows.map((r) => r.id);
    };

    expect(await repairableWith("EUR")).toContain(id);
    expect(await repairableWith(null)).not.toContain(id);
  });

  it("sets updated_at when a refresh writes and leaves the row alone when nothing changed", async () => {
    const record = sourceRecord({
      source: "mydata_received",
      externalRef: "REF-UPD",
      amount: "100.00",
      sourceGrossAmount: "100.00",
    });
    const first = await ingestSourceRecord(orgId, record, {
      manualOnly: true,
    });
    const old = new Date("2020-01-01T00:00:00Z");
    await dbHolder.current
      .update(inboxItems)
      .set({ updatedAt: old })
      .where(eq(inboxItems.id, first.inboxItemId));
    const same = record;
    await refreshStoredRow(orgId, first.inboxItemId, same, {
      manualOnly: true,
    });
    expect((await row(first.inboxItemId)).updatedAt).toEqual(old);

    await refreshStoredRow(
      orgId,
      first.inboxItemId,
      { ...same, bookedVat: "24.00" },
      { manualOnly: true },
    );
    expect((await row(first.inboxItemId)).updatedAt.getTime()).toBeGreaterThan(
      old.getTime(),
    );
  });

  /** The identity a re-read of the stored row carries, so only the field under test differs. */
  const identityOf = (r: Awaited<ReturnType<typeof row>>) => ({
    direction: r.direction,
    sourceUid: r.sourceUid,
    bareNumber: r.bareNumber,
    withheldAmount: r.withheldAmount,
    counterpartyName: r.counterpartyName,
    counterpartyTaxId: r.counterpartyTaxId,
  });

  const seedLinked = async (ref: string) => {
    const expense = await seedBill(dbHolder.current, orgId, {
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      supplierInvoiceNumber: ref,
      contactVatNumber: "123456789",
    });
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: `REF-${ref}`,
        amount: "124.00",
        documentNumber: ref,
        counterpartyTaxId: "EL123456789",
      }),
    );
    const stored = await row(first.inboxItemId);
    expect(stored.documentId).toBe(expense.id);
    expect(stored.reviewReason).toBeNull();
    return { expense, id: first.inboxItemId };
  };

  it("stores the review reason of a linked row and leaves its expense, link and cards alone", async () => {
    const { expense, id } = await seedLinked("LRR1");
    // A purchase payload whose lines build, so a fill is on offer while no reason is stored.
    await dbHolder.current
      .update(inboxItems)
      .set({
        rawPayloadJson: invoice("400000000000001", {
          series: "A",
          aa: "0001",
          date: "2026-03-10",
          lines: [{ net: "100.00", vat: "24.00", cat: "1" }],
        }),
      })
      .where(eq(inboxItems.id, id));
    const rowBefore = await row(id);
    expect(fillMissingVat.prepare?.(rowBefore)).not.toBeNull();
    const expenseOf = async () =>
      (
        await dbHolder.current
          .select()
          .from(documents)
          .where(eq(documents.id, expense.id))
      )[0]!;
    const flagsOf = () =>
      dbHolder.current
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
    const expenseBefore = await expenseOf();
    const flagsBefore = await flagsOf();

    const outcome = await refreshStoredRow(orgId, id, {
      ...identityOf(rowBefore),
      source: "mydata_received",
      amount: "124.00",
      reviewReason: "supplier_vat_charged",
    });

    expect(outcome).toBeNull();
    const after = await row(id);
    expect(after.reviewReason).toBe("supplier_vat_charged");
    expect(after.documentId).toBe(expense.id);
    expect(after.status).toBe(rowBefore.status);
    expect(after.amount).toBe(rowBefore.amount);
    expect(await expenseOf()).toEqual(expenseBefore);
    expect(await flagsOf()).toEqual(flagsBefore);
    // A row that needs a person gets no VAT fill.
    expect(fillMissingVat.prepare?.(after)).toBeNull();
  });

  it("writes nothing when a linked row is read again unchanged", async () => {
    const { id } = await seedLinked("LRR2");
    const old = new Date("2020-01-01T00:00:00Z");
    await dbHolder.current
      .update(inboxItems)
      .set({ updatedAt: old })
      .where(eq(inboxItems.id, id));

    await refreshStoredRow(orgId, id, {
      ...identityOf(await row(id)),
      source: "mydata_received",
      amount: "124.00",
    });

    expect((await row(id)).updatedAt).toEqual(old);
  });

  it("skips an ignored row", async () => {
    const first = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_received",
        externalRef: "IGN-1",
        amount: "10.00",
        sourceGrossAmount: "10.00",
      }),
      { ignoreReason: "type_not_used" },
    );
    await refreshStoredRow(orgId, first.inboxItemId, {
      source: "mydata_received",
      direction: "purchase",
      amount: "99.00",
      sourceGrossAmount: "99.00",
    });
    expect((await row(first.inboxItemId)).sourceGrossAmount).toBe("10.00");
  });

  it("keeps the stored tax ID of an organisation without a country package when the record is read again", async () => {
    const otherOrg = await seedOrg(
      dbHolder.current,
      "refresh-no-package",
      "CH",
    );
    const linkedExpense = await seedBill(dbHolder.current, otherOrg, {
      total: "124.00",
      subtotal: "100.00",
      taxAmount: "24.00",
      supplierInvoiceNumber: "NC-LINKED",
      contactVatNumber: "EL123456789",
    });

    for (const [ref, number, linked] of [
      ["NC-UNLINKED", "NC-UNLINKED", false],
      ["NC-LINKED", "NC-LINKED", true],
    ] as const) {
      const record = sourceRecord({
        source: "mydata_received",
        externalRef: ref,
        amount: "124.00",
        documentNumber: number,
        counterpartyTaxId: "EL123456789",
      });
      const first = await ingestSourceRecord(otherOrg, record, {
        manualOnly: true,
      });
      const before = await row(first.inboxItemId);
      expect(before.counterpartyTaxId).toBe("EL123456789");
      expect(before.documentId === linkedExpense.id).toBe(linked);

      await refreshStoredRow(otherOrg, first.inboxItemId, record, {
        manualOnly: true,
      });
      const after = await row(first.inboxItemId);
      expect(after.counterpartyTaxId).toBe("EL123456789");
      expect(after.updatedAt).toEqual(before.updatedAt);
    }
  });
});
