import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import { documentFlags, inboxItems } from "@opentab/db/schema";
import { readFor, seedOrg, sourceRecord } from "./helpers/documents-fixtures";
import { purchasesOf, seedBill } from "./helpers/purchase-view";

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

vi.mock("@/lib/tenancy/pool", async () =>
  (await import("./helpers/shared-db-mock")).poolOfDbMock(),
);
vi.mock("@/lib/db", () => ({
  get db() {
    return dbHolder.current;
  },
}));
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { ingestSourceRecord, isLegitimatelyUnmatched } from "@/lib/inbox";

describe("ingest hooks used by the myDATA sync", () => {
  let teardown: () => Promise<void>;
  let orgId: string;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
    orgId = await seedOrg(ctx.db, "ingest-hooks");
  });
  afterAll(async () => {
    await teardown();
  });

  const expenseCount = async () =>
    (await purchasesOf(dbHolder.current, orgId)).length;

  it("ignoreReason stores the row as IGNORED with the reason and creates nothing", async () => {
    const before = await expenseCount();
    const rec = sourceRecord();
    const first = await ingestSourceRecord(orgId, rec, {
      ignoreReason: "type_not_used",
    });
    expect(first.kind).toBe("ignored");
    const [row] = await dbHolder.current
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, first.inboxItemId));
    expect(row.status).toBe(3);
    expect(row.ignoreReason).toBe("type_not_used");
    expect(await expenseCount()).toBe(before);
    // A repeat does nothing and keeps the row ignored.
    const again = await ingestSourceRecord(orgId, rec, {
      ignoreReason: "type_not_used",
    });
    expect(again.kind).toBe("ignored");
  });

  it("manualOnly leaves an unmatched record alone, but still links an exact match", async () => {
    const before = await expenseCount();
    const out = await ingestSourceRecord(orgId, sourceRecord(), {
      manualOnly: true,
    });
    expect(out.kind).toBe("unmatched");
    expect(await expenseCount()).toBe(before);

    await seedBill(dbHolder.current, orgId, {
      contactVatNumber: "555555555",
      supplierInvoiceNumber: "MAN 1",
      total: "50.00",
    });
    const linked = await ingestSourceRecord(
      orgId,
      sourceRecord({
        counterpartyTaxId: "555555555",
        documentNumber: "MAN 1",
        amount: "50.00",
      }),
      { manualOnly: true },
    );
    expect(linked.kind).toBe("linked");
  });

  it("prepare replaces the default draft", async () => {
    const prepare = vi.fn(async () =>
      readFor(dbHolder.current, orgId, "124.00", "24.00", {
        number: "PREPARED",
      }),
    );
    const record = sourceRecord({ documentNumber: "PREPARED" });
    const out = await ingestSourceRecord(orgId, record, { prepare });
    expect(out.kind).toBe("created");
    expect(prepare).toHaveBeenCalledTimes(1);
    const bills = await purchasesOf(dbHolder.current, orgId);
    expect(
      bills.find((r) => r.id === (out as { expenseId: string }).expenseId),
    ).toMatchObject({ number: "PREPARED" });
  });

  it("an issued record in another currency is legitimately unmatched; one in euro is not", async () => {
    const usd = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "4000000099001",
        currency: "USD",
      }),
    );
    expect(usd.kind).toBe("unmatched");
    expect(await isLegitimatelyUnmatched(orgId, usd.inboxItemId)).toBe(true);
    const eur = await ingestSourceRecord(
      orgId,
      sourceRecord({
        source: "mydata_transmitted",
        direction: "sale",
        externalRef: "4000000099002",
        currency: "EUR",
      }),
    );
    expect(await isLegitimatelyUnmatched(orgId, eur.inboxItemId)).toBe(false);
  });

  it("isLegitimatelyUnmatched: credit note, open flag and a currency without a rate; not an ordinary row", async () => {
    const credit = await ingestSourceRecord(
      orgId,
      sourceRecord({ kind: "credit_note" }),
    );
    expect(await isLegitimatelyUnmatched(orgId, credit.inboxItemId)).toBe(true);

    const odd = await ingestSourceRecord(
      orgId,
      sourceRecord({ currency: "ZZZ" }),
    );
    expect(odd.kind).toBe("unmatched");
    expect(await isLegitimatelyUnmatched(orgId, odd.inboxItemId)).toBe(true);

    const plain = await ingestSourceRecord(
      orgId,
      sourceRecord({ counterpartyTaxId: "777777777" }),
      { manualOnly: true },
    );
    expect(await isLegitimatelyUnmatched(orgId, plain.inboxItemId)).toBe(false);
    await dbHolder.current.insert(documentFlags).values({
      orgId,
      kind: "possible_duplicate",
      inboxItemId: plain.inboxItemId,
    });
    expect(await isLegitimatelyUnmatched(orgId, plain.inboxItemId)).toBe(true);
  });
});
