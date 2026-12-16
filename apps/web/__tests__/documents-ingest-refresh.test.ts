import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { expenses, inboundDocuments } from "@opentab/db/schema";
import {
  seedExpense,
  seedOrg,
  sourceRecord,
} from "./helpers/documents-fixtures";

const { dbHolder, files } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
  files: new Map<string, Buffer>(),
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/documents/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(
    async (orgId: string, sha256: string, buffer: Buffer, name: string) => {
      const key = `${orgId}/sources/${sha256}.${name.split(".").pop()}`;
      files.set(key, buffer);
      return key;
    },
  ),
  getFile: vi.fn(async (key: string) => files.get(key)),
  deleteTempFile: vi.fn(async (key: string) => {
    files.delete(key);
  }),
}));

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord } from "@/lib/documents";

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
        .from(inboundDocuments)
        .where(eq(inboundDocuments.id, id))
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
    const stored = await row(first.inboundDocumentId);
    expect(stored.amount).toBe("100.00");
    expect(stored.sourceGrossAmount).toBe("224.00");
    expect(stored.selfAssessedVat).toBe("24.00");
    expect(stored.bookedVat).toBe("0.00");
    expect(stored.reviewReason).toBeNull();
  });

  it("refreshes only the source columns of a linked row and leaves its expense alone", async () => {
    const expense = await seedExpense(dbHolder.current, orgId, {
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
    const rowAfterFirst = await row(first.inboundDocumentId);
    expect(rowAfterFirst.matchedExpenseId).toBe(expense.id);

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

    const rowAfterSecond = await row(first.inboundDocumentId);
    expect(rowAfterSecond.bookedVat).toBe("24.00");
    expect(rowAfterSecond.sourceGrossAmount).toBe("124.00");
    expect(rowAfterSecond.amount).toBe("124.00");
    expect(rowAfterSecond.matchedExpenseId).toBe(expense.id);

    const [storedExpense] = await dbHolder.current
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, expense.id), eq(expenses.orgId, orgId)));
    expect(storedExpense!.total).toBe("124.00");
    expect(storedExpense!.taxAmount).toBe("24.00");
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

    const stored = await row(first.inboundDocumentId);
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
      .from(inboundDocuments)
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.externalRef, "ORG-X"),
        ),
      );
    expect(orgARow!.sourceGrossAmount).toBe("10.00");
  });
});
