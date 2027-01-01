import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { allDocuments } from "../helpers/all-documents";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  countryIntegrationSubmissions,
  documentFlags,
  documents as documentRows,
  inboxItems,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";
import {
  seedInvoice,
  seedOrg,
  sourceRecord,
} from "../helpers/documents-fixtures";
import { seedBill } from "../helpers/purchase-view";

// Cross-org isolation for lib/inbox: every function takes an orgId and
// must never read, link or change another org's rows.

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: {
    current: null as unknown as Awaited<
      ReturnType<typeof import("@opentab/db/test-utils").createTestDb>
    >["db"],
  },
}));

// PGlite has one connection, so the real advisory lock is not available.
vi.mock("@/lib/inbox/lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/inbox/lock")>()),
  withOrgLock: (_orgId: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/tenancy/pool", async () => {
  const shared = await import("@/lib/db");
  return {
    get appDb() {
      return shared.db;
    },
  };
});
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));

vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, markSourceRecordsDeleted } from "@/lib/inbox";
import { listExceptions } from "../helpers/inbox-readers";
import { findSubmittedInvoice } from "@/lib/inbox/match";
import { resolveFlag } from "../helpers/inbox-writers";

describe("documents — cross-org isolation", () => {
  let teardown: () => Promise<void>;
  let orgAId: string;
  let orgBId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgAId = await seedOrg(ctx.db, "xorg-docs-a");
    orgBId = await seedOrg(ctx.db, "xorg-docs-b");
  });

  afterAll(async () => {
    await teardown();
  });

  it("org A cannot list org B's exceptions or documents", async () => {
    await seedBill(dbHolder.current, orgBId, {
      supplierInvoiceNumber: "LIST1",
    });
    const outcome = await ingestSourceRecord(
      orgBId,
      sourceRecord({
        externalRef: "XB-1",
        documentNumber: "LIST1",
        amount: "2.00",
      }),
    );
    expect(outcome.kind).toBe("flagged");

    const exceptions = await listExceptions(orgAId);
    const documents = await allDocuments(orgAId);

    expect(exceptions).toEqual([]);
    expect(documents).toEqual([]);
    expect(await listExceptions(orgBId)).not.toEqual([]);
  });

  it("ingest in org A never links to org B's matching bill", async () => {
    const billB = await seedBill(dbHolder.current, orgBId, {
      supplierInvoiceNumber: "TPY12",
      contactVatNumber: "123456789",
    });

    const outcome = await ingestSourceRecord(
      orgAId,
      sourceRecord({ externalRef: "XA-1" }),
    );

    expect(outcome.kind).toBe("created");
    const [doc] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, outcome.inboxItemId));
    expect(doc.orgId).toBe(orgAId);
    expect(doc.documentId).not.toBe(billB.id);
  });

  it("the same (source, externalRef) is independent per org", async () => {
    const record = sourceRecord({ externalRef: "SHARED-REF" });

    const a = await ingestSourceRecord(orgAId, record);
    const b = await ingestSourceRecord(orgBId, record);

    expect(a.inboxItemId).not.toBe(b.inboxItemId);
    expect(b.kind).not.toBe("duplicate");
  });

  it("findSubmittedInvoice ignores another org's submission", async () => {
    const invoiceB = await seedInvoice(dbHolder.current, orgBId);
    await dbHolder.current.insert(countryIntegrationSubmissions).values({
      orgId: orgBId,
      countryCode: "GR",
      kind: "mydata",
      documentId: invoiceB.id,
      externalId: "400001234567891",
    });

    expect(
      await findSubmittedInvoice(dbHolder.current, orgAId, "400001234567891"),
    ).toBeNull();
    expect(
      await findSubmittedInvoice(dbHolder.current, orgBId, "400001234567891"),
    ).toBe(invoiceB.id);
  });

  it("org A cannot resolve org B's flag", async () => {
    await seedBill(dbHolder.current, orgBId, {
      supplierInvoiceNumber: "NN9",
      contactVatNumber: "123456789",
    });
    const outcome = await ingestSourceRecord(
      orgBId,
      sourceRecord({
        externalRef: "XB-FLAG",
        documentNumber: "NN9",
        amount: "1.00",
      }),
    );
    if (outcome.kind !== "flagged") throw new Error("expected flagged");

    const result = await resolveFlag(orgAId, outcome.flagIds[0], "dismiss");

    expect(result).toEqual({ kind: "not_found" });
    const [flag] = await dbHolder.current
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, outcome.flagIds[0]));
    expect(flag.status).toBe("open");
  });

  it("markSourceRecordsDeleted only touches the caller's org", async () => {
    const created = await ingestSourceRecord(
      orgBId,
      sourceRecord({ externalRef: "XB-DEL", counterpartyTaxId: "888888888" }),
    );
    if (created.kind !== "created") throw new Error("expected created");

    await dbHolder.current.transaction((tx) =>
      markSourceRecordsDeleted(tx as never, orgAId, created.expenseId),
    );

    const [doc] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(
        and(
          eq(inboxItems.id, created.inboxItemId),
          eq(inboxItems.orgId, orgBId),
        ),
      );
    expect(doc.status).toBe(INBOX_ITEM_STATUS.MATCHED);
    expect(
      (
        await dbHolder.current
          .select()
          .from(documentRows)
          .where(eq(documentRows.id, created.expenseId))
      ).length,
    ).toBe(1);
  });
});
