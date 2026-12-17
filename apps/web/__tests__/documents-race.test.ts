/**
 * Race checks for the per-organisation ingest lock. They need a real
 * PostgreSQL (PGlite has one connection), so they only run when
 * DOCUMENTS_RACE=1 and DATABASE_URL points at a database with the schema
 * applied. Run them with `scripts/documents-race.sh`.
 */
import { describe, it, expect, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  expenses,
  inboundDocuments,
  organisations,
} from "@opentab/db/schema";

const enabled = process.env.DOCUMENTS_RACE === "1";

vi.mock("@/lib/expenses/file-storage", () => ({
  storeSourceFile: vi.fn(async () => "race/file"),
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { db } from "@/lib/db";
import { ingestSourceRecord, resolveFlag } from "@/lib/documents";
import { NestedOrgLockError, withOrgLock } from "@/lib/documents/lock";

const createdOrgs: string[] = [];

async function newOrg() {
  const slug = `race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values({ name: slug, slug, countryCode: "GR" })
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  return org.id;
}

let n = 0;
const record = (overrides: Record<string, unknown> = {}) => {
  n += 1;
  return {
    source: "mydata_received",
    direction: "purchase" as const,
    externalRef: `RACE-${randomUUID()}-${n}`,
    kind: "invoice",
    counterpartyTaxId: "EL123456789",
    counterpartyName: "Supplier SA",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "TPY 0012",
    ...overrides,
  };
};

const expensesOf = (orgId: string) =>
  db.select().from(expenses).where(eq(expenses.orgId, orgId));

describe.skipIf(!enabled)("documents ingest lock (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db
      .delete(documentFlags)
      .where(inArray(documentFlags.orgId, createdOrgs));
    await db
      .delete(inboundDocuments)
      .where(inArray(inboundDocuments.orgId, createdOrgs));
    await db.delete(expenses).where(inArray(expenses.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("AC-1: two sources, same document: one expense, the second is linked (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const outcomes = await Promise.all([
        ingestSourceRecord(orgId, record({ source: "mydata_received" })),
        ingestSourceRecord(orgId, record({ source: "mailbox" })),
      ]);

      expect(await expensesOf(orgId)).toHaveLength(1);
      expect(outcomes.map((o) => o.kind).sort()).toEqual(["created", "linked"]);
    }
  }, 120_000);

  it("AC-2: no number on either record: one expense and one possible-duplicate flag (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const outcomes = await Promise.all([
        ingestSourceRecord(
          orgId,
          record({ source: "mydata_received", documentNumber: null }),
        ),
        ingestSourceRecord(
          orgId,
          record({ source: "mailbox", documentNumber: null }),
        ),
      ]);

      expect(await expensesOf(orgId)).toHaveLength(1);
      expect(outcomes.map((o) => o.kind).sort()).toEqual([
        "created",
        "flagged",
      ]);
      expect(
        await db
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.orgId, orgId)),
      ).toHaveLength(1);
    }
  }, 120_000);

  it("AC-3: an ingest for one organisation does not wait for another's turn", async () => {
    const [slowOrg, otherOrg] = [await newOrg(), await newOrg()];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holding!: () => void;
    const started = new Promise<void>((r) => (holding = r));
    const slow = withOrgLock(slowOrg, async () => {
      holding();
      await held;
    });
    await started;

    const t0 = Date.now();
    const outcome = await ingestSourceRecord(otherOrg, record());
    const waited = Date.now() - t0;
    release();
    await slow;

    expect(outcome.kind).toBe("created");
    expect(waited).toBeLessThan(5_000);
  }, 30_000);

  it("AC-3: the same organisation does wait for its turn", async () => {
    const orgId = await newOrg();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let holding!: () => void;
    const started = new Promise<void>((r) => (holding = r));
    const slow = withOrgLock(orgId, async () => {
      holding();
      await held;
    });
    await started;

    let done = false;
    const waiting = ingestSourceRecord(orgId, record()).then((o) => {
      done = true;
      return o;
    });
    // eslint-disable-next-line no-restricted-syntax -- proves the waiter stays blocked while the lock is held: no event to await
    await new Promise((r) => setTimeout(r, 1_500));
    expect(done).toBe(false);

    release();
    await slow;
    expect((await waiting).kind).toBe("created");
  }, 30_000);

  it("a nested lock for the same organisation does not wait for itself", async () => {
    const orgId = await newOrg();

    const t0 = Date.now();
    const result = await withOrgLock(orgId, () =>
      withOrgLock(orgId, async () => "inner"),
    );
    const elapsed = Date.now() - t0;

    expect(result).toBe("inner");
    expect(elapsed).toBeLessThan(5_000);
  }, 30_000);

  it("a nested lock for another organisation is rejected at once", async () => {
    const [a, b] = await Promise.all([newOrg(), newOrg()]);

    const t0 = Date.now();
    await expect(
      withOrgLock(a, () => withOrgLock(b, async () => "inner")),
    ).rejects.toBeInstanceOf(NestedOrgLockError);

    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 30_000);

  it("AC-4: 30 ingests across 12 organisations in parallel all finish", async () => {
    const orgIds = await Promise.all(Array.from({ length: 12 }, newOrg));
    const outcomes = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        ingestSourceRecord(
          orgIds[i % 12],
          record({
            documentNumber: `N-${i}`,
            counterpartyTaxId: `7000000${i}`,
          }),
        ),
      ),
    );

    expect(outcomes).toHaveLength(30);
    expect(outcomes.every((o) => o.kind === "created")).toBe(true);
  }, 90_000);

  /** E1 booked, and R2 of the same UID with another total flagged against it. */
  async function flaggedSibling() {
    const orgId = await newOrg();
    const uid = `UID-${randomUUID()}`;
    const first = await ingestSourceRecord(orgId, record({ sourceUid: uid }));
    if (first.kind !== "created") throw new Error(`not booked: ${first.kind}`);
    const second = await ingestSourceRecord(
      orgId,
      record({ sourceUid: uid, amount: "150.00" }),
    );
    if (second.kind !== "flagged")
      throw new Error(`not flagged: ${second.kind}`);
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(eq(documentFlags.orgId, orgId));
    // The card of a possible duplicate is what "Not a duplicate" answers.
    await db
      .update(documentFlags)
      .set({ kind: "possible_duplicate" })
      .where(eq(documentFlags.id, flag.id));
    return { orgId, uid, flagId: flag.id };
  }

  it("RACE-7: Not a duplicate on one UID sibling while another is ingested: no deadlock, rows add up", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { orgId, uid, flagId } = await flaggedSibling();
      const started = Date.now();
      const [clicked] = await Promise.all([
        resolveFlag(orgId, flagId, "not_duplicate"),
        ingestSourceRecord(orgId, record({ sourceUid: uid, amount: "150.00" })),
      ]);

      expect(Date.now() - started).toBeLessThan(10_000);
      expect(clicked.kind).toBe("created");
      expect(await expensesOf(orgId)).toHaveLength(2);
      const rows = await db
        .select()
        .from(inboundDocuments)
        .where(eq(inboundDocuments.orgId, orgId));
      expect(rows).toHaveLength(3);
      const flags = await db
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
      for (const row of rows.filter((r) => r.status === 0)) {
        expect(
          flags.some(
            (f) => f.inboundDocumentId === row.id && f.status === "open",
          ),
        ).toBe(true);
      }
    }
  }, 120_000);

  it("RACE-8: Not a duplicate clicked twice: one created, one not_found, one new expense (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { orgId, flagId } = await flaggedSibling();
      const results = await Promise.all([
        resolveFlag(orgId, flagId, "not_duplicate"),
        resolveFlag(orgId, flagId, "not_duplicate"),
      ]);

      expect(results.map((r) => r.kind).sort()).toEqual([
        "created",
        "not_found",
      ]);
      expect(await expensesOf(orgId)).toHaveLength(2);
    }
  }, 120_000);
});
