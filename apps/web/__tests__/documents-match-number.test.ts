import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "@opentab/db/test-utils";
import {
  documentFlags,
  inboxItems,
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
vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(async (key: string) => files.get(key)),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(
    importOriginal,
    (key, bytes) => files.set(key, bytes),
  ),
);
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import {
  completeSourceRecord,
  ingestSourceRecord,
  stageSourceFile,
  type ReadRecord,
} from "@/lib/inbox";
import { createBillFromRecord, resolveFlag } from "./helpers/inbox-writers";
import { orgScope } from "./helpers/org-scope";

// A flag only, never a link: the same bill must not become a second expense
// without a question, and a different bill must not be flagged.

let n = 0;
const read = (over: Partial<ReadRecord> = {}): ReadRecord => ({
  kind: "invoice",
  amount: "124.00",
  currency: "EUR",
  issueDate: "2026-03-10",
  documentNumber: "TPY 12",
  counterpartyName: "Supplier SA",
  counterpartyTaxId: "EL123456789",
  ...over,
});

describe("one bill that is read twice", () => {
  let teardown: () => Promise<void>;
  const db = () => dbHolder.current;

  beforeAll(async () => {
    const ctx = await createTestDb();
    dbHolder.current = ctx.db;
    teardown = ctx.teardown;
  });
  afterAll(async () => {
    await teardown();
  });

  async function mail(orgId: string, over: Partial<ReadRecord>) {
    n++;
    const buffer = Buffer.from(`%PDF-1.7 bill ${n}`);
    const sha = createHash("sha256").update(buffer).digest("hex");
    const staged = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${n}#${sha}`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    return completeSourceRecord(orgId, staged.inboxItemId, read(over));
  }
  const count = async (orgId: string) =>
    (await purchasesOf(db(), orgId)).length;

  it("flags a mail file with no supplier VAT number: same number, total and date", async () => {
    const orgId = await seedOrg(db(), "mn-notax");
    await seedBill(db(), orgId);
    const out = await mail(orgId, { counterpartyTaxId: null });
    expect(out.kind).toBe("flagged");
    expect(await count(orgId)).toBe(1);
  });

  it("flags the other order: the tax office record after a mail expense without VAT number", async () => {
    const orgId = await seedOrg(db(), "mn-notax-first");
    const first = await mail(orgId, { counterpartyTaxId: null });
    expect(first.kind).toBe("created");
    const out = await ingestSourceRecord(orgId, sourceRecord());
    expect(out.kind).toBe("flagged");
    if (out.kind !== "flagged") return;
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, out.flagIds[0]));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
    // "Not a duplicate" keeps both expenses.
    const res = await resolveFlag(orgId, flag.id, "not_duplicate");
    expect(res.kind).toBe("created");
    expect(await count(orgId)).toBe(2);
    const [closed] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.id, flag.id));
    expect(closed.status).not.toBe(DOCUMENT_FLAG_STATUS.OPEN);
  });

  it("does not flag the same number and total when the date is far apart", async () => {
    const orgId = await seedOrg(db(), "mn-notax-date");
    await seedBill(db(), orgId, { expenseDate: "2026-01-02" });
    const out = await mail(orgId, { counterpartyTaxId: null });
    expect(out.kind).toBe("created");
  });

  it("a mail file after a synced purchase of the same supplier with another number and amount is booked, no flag", async () => {
    const orgId = await seedOrg(db(), "mn-distinct-mail-last");
    const first = await ingestSourceRecord(orgId, sourceRecord());
    expect(first.kind).toBe("created");
    const out = await mail(orgId, {
      documentNumber: "TPY 99",
      amount: "50.00",
      issueDate: "2026-03-12",
    });
    expect(out.kind).toBe("created");
    expect(await count(orgId)).toBe(2);
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(0);
  });

  it("a synced purchase after a mail file of the same supplier with another number and amount is booked, no flag", async () => {
    const orgId = await seedOrg(db(), "mn-distinct-sync-last");
    const first = await mail(orgId, {});
    expect(first.kind).toBe("created");
    const out = await ingestSourceRecord(
      orgId,
      sourceRecord({
        documentNumber: "TPY 99",
        amount: "50.00",
        issueDate: "2026-03-12",
      }),
    );
    expect(out.kind).toBe("created");
    expect(await count(orgId)).toBe(2);
    const flags = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flags).toHaveLength(0);
  });

  it("flags a bare number against one with a series: same supplier and total", async () => {
    const orgId = await seedOrg(db(), "mn-series");
    await seedBill(db(), orgId);
    const out = await mail(orgId, { documentNumber: "12" });
    expect(out.kind).toBe("flagged");
  });

  it("flags the series against a bare number in the other order", async () => {
    const orgId = await seedOrg(db(), "mn-series-back");
    await seedBill(db(), orgId, { supplierInvoiceNumber: "12" });
    const out = await mail(orgId, { documentNumber: "TPY 12" });
    expect(out.kind).toBe("flagged");
  });

  it("does not flag a bare number with a different total", async () => {
    const orgId = await seedOrg(db(), "mn-series-total");
    await seedBill(db(), orgId);
    const out = await mail(orgId, { documentNumber: "12", amount: "130.00" });
    expect(out.kind).toBe("created");
  });

  it("does not flag a number that only ends in the same digits", async () => {
    const orgId = await seedOrg(db(), "mn-series-digits");
    await seedBill(db(), orgId, { supplierInvoiceNumber: "112" });
    const out = await mail(orgId, { documentNumber: "12" });
    expect(out.kind).toBe("created");
  });

  it("Create expense on a read file that was never settled finds the duplicate, not a second expense", async () => {
    const orgId = await seedOrg(db(), "mn-create");
    await seedBill(db(), orgId);
    n++;
    const buffer = Buffer.from(`%PDF-1.7 bill ${n}`);
    const staged = await stageSourceFile(orgScope(db(), orgId), orgId, {
      buffer,
      name: "bill.pdf",
      mimeType: "application/pdf",
      externalRef: `mail-${n}#x`,
      mailDate: "2026-03-11",
    });
    if (staged.kind !== "staged") throw new Error("expected staged");
    // Read and saved, but the settling step was lost.
    await db()
      .update(inboxItems)
      .set({
        amount: "124.00",
        currency: "EUR",
        issueDate: "2026-03-10",
        documentNumber: "TPY 12",
        documentNumberNormalized: "TPY12",
        counterpartyName: "Supplier SA",
        rawPayloadJson: { read: { state: "done" } },
      })
      .where(eq(inboxItems.id, staged.inboxItemId));

    const out = await createBillFromRecord(orgId, staged.inboxItemId);
    expect(out).toEqual({ kind: "unsupported", reason: "duplicate_found" });
    expect(await count(orgId)).toBe(1);
    const [flag] = await db()
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    expect(flag.kind).toBe(DOCUMENT_FLAG_KIND.POSSIBLE_DUPLICATE);
    expect(flag.inboxItemId).toBe(staged.inboxItemId);
    expect(flag.detailJson).toHaveProperty("differences");
  });

  it("does not flag a monthly bill of the same amount with consecutive numbers", async () => {
    const orgId = await seedOrg(db(), "mn-monthly");
    await seedBill(db(), orgId, {
      supplierInvoiceNumber: "11",
      expenseDate: "2026-02-10",
    });
    const feb = await mail(orgId, { documentNumber: "12" });
    expect(feb.kind).toBe("created");
    const mar = await mail(orgId, {
      documentNumber: "13",
      issueDate: "2026-04-10",
    });
    expect(mar.kind).toBe("created");
    const bare = await ingestSourceRecord(
      orgId,
      sourceRecord({ documentNumber: "14", issueDate: "2026-05-10" }),
    );
    expect(bare.kind).toBe("created");
    expect(await count(orgId)).toBe(4);
  });
});
