/**
 * Race checks for the per-organisation ingest lock. They need real PostgreSQL
 * (PGlite has one connection), so they only run when TENANCY_PG=1 and
 * DATABASE_URL points at a database with the schema applied. CI runs them in
 * the "Real Postgres tests" step and fails them there when TENANCY_PG is
 * missing. Locally: scripts/documents-race.sh.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "crypto";
import { inspect } from "node:util";
import { and, eq, inArray } from "drizzle-orm";
import {
  documentFlags,
  contacts,
  documentAttachments,
  documents,
  files,
  inboxItems,
  INBOX_ITEM_STATUS,
  organisations,
  paymentAllocations,
  payments,
  users,
} from "@opentab/db/schema";
import { fillOf } from "./helpers/documents-fixtures";
import { invoice as parsedInvoice } from "./helpers/mydata-sync-fixtures";

const enabled = process.env.TENANCY_PG === "1";

// In CI a skipped file would hide a dropped TENANCY_PG: fail instead.
it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

// RACE-6 turns the organisation's turn off, so the unique index and the row
// locks alone must keep the books right.
const lockOff = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/inbox/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/inbox/lock")>();
  return {
    ...actual,
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>) =>
      lockOff.on ? fn() : actual.withOrgLock(orgId, fn),
  };
});

vi.mock("@/lib/expenses/file-storage", () => ({
  getFile: vi.fn(),
  deleteTempFile: vi.fn(),
}));
vi.mock("@/lib/storage", async (importOriginal) =>
  (await import("./helpers/memory-storage")).memoryStorage(importOriginal),
);
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/jobs/queues", () => ({ enqueue: vi.fn() }));
vi.mock("@/lib/fx", () => ({
  getFxRateWithFallback: vi.fn(async () => ({ rate: 1 })),
}));

import { db } from "@/lib/db";
import {
  ingestSourceRecord,
  resumeSourceRecord,
  storeAndAttachFile,
} from "@/lib/inbox";
import { NestedOrgLockError, takeOrgTurn, withOrgLock } from "@/lib/inbox/lock";
import { mergeSuggestedBills } from "@/lib/inbox/bill-merge";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";
import { createFlag } from "@/lib/inbox/create-flag";
import { createBill, lockDocuments } from "@/lib/books";
import { getSession } from "@/lib/session";
import { runAction } from "@/lib/web-context";
import {
  editedByPerson,
  purchasesOf,
  voidedByPerson,
} from "./helpers/purchase-view";
import { testOrg } from "@opentab/db/test-utils";
import { resolveFlag } from "./helpers/inbox-writers";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { toSourceRecord } = await import(`${mydata}/mapper`);
const { prepareReceived } = await import(`${mydata}/received-builder`);
const { buildSaleDocument } = await import(`${mydata}/sale-document-builder`);

const createdOrgs: string[] = [];

async function newOrg() {
  const slug = `race-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  createdOrgs.push(org.id);
  return org.id;
}

let n = 0;
const record = (overrides: Record<string, unknown> = {}) => {
  n += 1;
  return {
    source: "mydata_received" as const,
    direction: "purchase" as const,
    externalRef: `RACE-${randomUUID()}-${n}`,
    kind: "invoice" as const,
    counterpartyTaxId: "EL123456789",
    counterpartyName: "Supplier SA",
    amount: "124.00",
    currency: "EUR",
    issueDate: "2026-03-10",
    documentNumber: "TPY 0012",
    ...overrides,
  };
};

/** Every bill the organisation has, the void ones too. */
const billsOf = (orgId: string) => purchasesOf(db as never, orgId);
const liveOf = async (orgId: string) =>
  (await billsOf(orgId)).filter((b) => b.status !== "void");

/** A failure prints each rejection in full: the error, its cause and SQLSTATE. */
function expectAllFulfilled(settled: PromiseSettledResult<unknown>[]) {
  const rejections = settled.flatMap((s, call) =>
    s.status === "rejected" ? [`call ${call}: ${inspect(s.reason)}`] : [],
  );
  expect(rejections).toEqual([]);
}

describe.skipIf(!enabled)("documents ingest lock (real PostgreSQL)", () => {
  afterAll(async () => {
    if (createdOrgs.length === 0) return;
    await db
      .delete(documentFlags)
      .where(inArray(documentFlags.orgId, createdOrgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, createdOrgs));
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, createdOrgs));
    await db.delete(files).where(inArray(files.orgId, createdOrgs));
    await db
      .delete(paymentAllocations)
      .where(inArray(paymentAllocations.orgId, createdOrgs));
    await db.delete(payments).where(inArray(payments.orgId, createdOrgs));
    await db.delete(documents).where(inArray(documents.orgId, createdOrgs));
    await db.delete(contacts).where(inArray(contacts.orgId, createdOrgs));
    await db
      .delete(organisations)
      .where(inArray(organisations.id, createdOrgs));
  });

  it("AC-1: two sources, same document: one expense, the second is linked (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const outcomes = await Promise.all([
        ingestSourceRecord(
          orgId,
          record({ source: "mydata_received" as const }),
        ),
        ingestSourceRecord(orgId, record({ source: "mailbox" as const })),
      ]);

      expect(await liveOf(orgId)).toHaveLength(1);
      expect(outcomes.map((o) => o.kind).sort()).toEqual(["created", "linked"]);
    }
  }, 120_000);

  it("a sync and Keep supplier on one tax ID: one contact on both bills, no deadlock (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const userId = randomUUID();
      await db
        .insert(users)
        .values({ id: userId, email: `${userId}@example.test`, name: "U" });
      vi.mocked(getSession).mockResolvedValue({
        user: { id: userId },
        role: "owner",
        org: { id: orgId, countryCode: "GR" },
      } as never);
      const expense = await db.transaction((tx) =>
        createBill(tx, {
          document: {
            orgId,
            kind: "bill",
            origin: "manual",
            number: "R 1",
            issueDate: "2026-02-01",
            currencyCode: "EUR",
            counterpartyName: "Supplier SA",
            counterpartyTaxId: "123456789",
            content: {
              mode: "computed",
              lines: [
                { name: "Rent", quantity: "1", unitPrice: "50", taxes: [] },
              ],
            },
          },
          paidOn: "2026-02-01",
        }),
      );
      const doc = parsedInvoice(`4000000${String(++n).padStart(8, "0")}`);

      const settled = await Promise.allSettled([
        ingestSourceRecord(orgId, toSourceRecord(doc, "received"), {
          prepare: (row) => prepareReceived(row, doc),
        }),
        runAction("keep_expense_supplier", { documentId: expense.id }),
      ]);

      expectAllFulfilled(settled);
      expect(settled.map((s) => s.status === "fulfilled" && s.value)).toEqual([
        expect.objectContaining({ kind: "created" }),
        expect.objectContaining({ ok: true }),
      ]);
      const made = await db
        .select()
        .from(contacts)
        .where(eq(contacts.orgId, orgId));
      expect(made).toHaveLength(1);
      expect((await liveOf(orgId)).map((b) => b.contactId)).toEqual([
        made[0].id,
        made[0].id,
      ]);
    }
  }, 120_000);

  it("AC-2: no number on either record: both are booked and one suggestion card names the older (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const outcomes = await Promise.all([
        ingestSourceRecord(
          orgId,
          record({ source: "mydata_received" as const, documentNumber: null }),
        ),
        ingestSourceRecord(
          orgId,
          record({ source: "mailbox" as const, documentNumber: null }),
        ),
      ]);

      expect(await liveOf(orgId)).toHaveLength(2);
      expect(outcomes.map((o) => o.kind)).toEqual(["created", "created"]);
      const flags = await db
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
      expect(flags.map((f) => f.kind)).toEqual(["suggested_match"]);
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

    const t0 = performance.now();
    const outcome = await ingestSourceRecord(otherOrg, record());
    const waited = performance.now() - t0;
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

    const t0 = performance.now();
    const result = await withOrgLock(orgId, () =>
      withOrgLock(orgId, async () => "inner"),
    );
    const elapsed = performance.now() - t0;

    expect(result).toBe("inner");
    expect(elapsed).toBeLessThan(5_000);
  }, 30_000);

  it("a nested lock for another organisation is rejected at once", async () => {
    const [a, b] = await Promise.all([newOrg(), newOrg()]);

    const t0 = performance.now();
    await expect(
      withOrgLock(a, () => withOrgLock(b, async () => "inner")),
    ).rejects.toBeInstanceOf(NestedOrgLockError);

    expect(performance.now() - t0).toBeLessThan(5_000);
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
      const started = performance.now();
      const [clicked] = await Promise.all([
        resolveFlag(orgId, flagId, "not_duplicate"),
        ingestSourceRecord(orgId, record({ sourceUid: uid, amount: "150.00" })),
      ]);

      expect(performance.now() - started).toBeLessThan(10_000);
      expect(clicked.kind).toBe("created");
      expect(await liveOf(orgId)).toHaveLength(2);
      const rows = await db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.orgId, orgId));
      expect(rows).toHaveLength(3);
      const flags = await db
        .select()
        .from(documentFlags)
        .where(eq(documentFlags.orgId, orgId));
      for (const row of rows.filter((r) => r.status === 0)) {
        expect(
          flags.some((f) => f.inboxItemId === row.id && f.status === "open"),
        ).toBe(true);
      }
    }
  }, 120_000);

  /** An amount_mismatch card: a second record of one UID with another amount. */
  async function mismatchCard() {
    const { orgId, uid, flagId } = await flaggedSibling();
    await db
      .update(documentFlags)
      .set({ kind: "amount_mismatch" })
      .where(eq(documentFlags.id, flagId));
    return { orgId, uid, flagId };
  }

  it("RACE-20: Keep mine clicked twice at once: one resolved, one already settled, the record linked once (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const { orgId, flagId } = await mismatchCard();
      const started = performance.now();
      const results = await Promise.all([
        resolveFlag(orgId, flagId, "keep"),
        resolveFlag(orgId, flagId, "keep"),
      ]);

      expect(performance.now() - started).toBeLessThan(10_000);
      expect(results.map((r) => r.kind).sort()).toEqual([
        "resolved",
        "unsupported",
      ]);
      expect(results).toContainEqual({
        kind: "unsupported",
        reason: "already_settled",
      });
      const rows = await rowsOf(orgId);
      const entered = rows.filter((r) => r.linkMethod === "entered");
      expect(entered).toHaveLength(1);
      expect(await liveOf(orgId)).toHaveLength(1);
    }
  }, 120_000);

  it("RACE-23: Keep mine while a sibling record of the UID is ingested: no deadlock, one link (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { orgId, uid, flagId } = await mismatchCard();
      const started = performance.now();
      const [clicked] = await Promise.all([
        resolveFlag(orgId, flagId, "keep"),
        ingestSourceRecord(orgId, record({ sourceUid: uid, amount: "150.00" })),
      ]);

      expect(performance.now() - started).toBeLessThan(10_000);
      expect(clicked.kind).toBe("resolved");
      expect(await liveOf(orgId)).toHaveLength(1);
      const entered = (await rowsOf(orgId)).filter(
        (r) => r.linkMethod === "entered",
      );
      expect(entered).toHaveLength(1);
      // The sibling is never lost: matched, or waiting with an open card.
      const flags = await flagsOf(orgId);
      for (const row of await rowsOf(orgId)) {
        expect(
          row.status === INBOX_ITEM_STATUS.MATCHED ||
            flags.some((f) => f.inboxItemId === row.id && f.status === "open"),
        ).toBe(true);
      }
    }
  }, 120_000);

  it("RACE-8: Not a duplicate clicked twice: one created, one already settled, one new expense (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { orgId, flagId } = await flaggedSibling();
      const results = await Promise.all([
        resolveFlag(orgId, flagId, "not_duplicate"),
        resolveFlag(orgId, flagId, "not_duplicate"),
      ]);

      expect(results.map((r) => r.kind).sort()).toEqual([
        "created",
        "unsupported",
      ]);
      expect(results).toContainEqual({
        kind: "unsupported",
        reason: "already_settled",
      });
      expect(await liveOf(orgId)).toHaveLength(2);
    }
  }, 120_000);

  const rowsOf = (orgId: string) =>
    db.select().from(inboxItems).where(eq(inboxItems.orgId, orgId));
  const flagsOf = (orgId: string) =>
    db.select().from(documentFlags).where(eq(documentFlags.orgId, orgId));

  it("RACE-5: two MARKs of one UID in parallel: one expense, both rows linked to it (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const sourceUid = `UID-${randomUUID()}`;
      const outcomes = await Promise.all([
        ingestSourceRecord(orgId, record({ sourceUid })),
        ingestSourceRecord(orgId, record({ sourceUid })),
      ]);

      expect(outcomes.map((o) => o.kind).sort()).toEqual(["created", "linked"]);
      const made = await liveOf(orgId);
      expect(made).toHaveLength(1);
      const rows = await rowsOf(orgId);
      expect(rows.map((r) => r.status)).toEqual([
        INBOX_ITEM_STATUS.MATCHED,
        INBOX_ITEM_STATUS.MATCHED,
      ]);
      expect(rows.every((r) => r.documentId === made[0].id)).toBe(true);
    }
  }, 120_000);

  /** A sale of 124.00 numbered A 0040 with the UID of its document; one MARK per call. */
  const sale = (uid: string, aa = "0040") => ({
    ...parsedInvoice(`4000000${String(++n).padStart(8, "0")}`, {
      counterpartVat: "987654321",
      aa,
    }),
    uid,
  });
  const ingestSale = (orgId: string, doc: ReturnType<typeof sale>) =>
    ingestSourceRecord(orgId, toSourceRecord(doc, "transmitted"), {
      buildInvoice: async (r) => ({
        invoiceId: (await buildSaleDocument(db, orgId, r, doc, "invoice"))
          .documentId,
      }),
    });
  const documentsOf = (orgId: string, kind: "invoice" | "credit_note") =>
    db
      .select()
      .from(documents)
      .where(and(eq(documents.orgId, orgId), eq(documents.kind, kind)));
  const invoicesOf = (orgId: string) => documentsOf(orgId, "invoice");
  /** A sale credit note of 124.00 numbered A 0040, as the tax office sends it. */
  const credit = (uid: string) => ({
    ...parsedInvoice(`4000000${String(++n).padStart(8, "0")}`, {
      type: "5.1",
      counterpartVat: "987654321",
      aa: "0040",
    }),
    uid,
  });
  const ingestCredit = (orgId: string, doc: ReturnType<typeof credit>) =>
    ingestSourceRecord(orgId, toSourceRecord(doc, "transmitted"), {
      buildCreditNote: async (r) => ({
        creditNoteId: (
          await buildSaleDocument(db, orgId, r, doc, "credit_note")
        ).documentId,
      }),
    });
  const creditsOf = (orgId: string) => documentsOf(orgId, "credit_note");
  it("RACE-10: two MARKs of one UID in parallel: one invoice, both rows linked to it (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const uid = `UID-${randomUUID()}`;
      const outcomes = await Promise.all([
        ingestSale(orgId, sale(uid)),
        ingestSale(orgId, sale(uid)),
      ]);
      expect(outcomes.map((o) => o.kind).sort()).toEqual([
        "created_invoice",
        "linked",
      ]);
      const made = await invoicesOf(orgId);
      expect(made).toHaveLength(1);
      const rows = await rowsOf(orgId);
      expect(rows.every((r) => r.documentId === made[0].id)).toBe(true);
    }
  }, 120_000);

  it("RACE-10 (credit note): two MARKs of one UID in parallel: one credit note, both rows linked to it (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const uid = `UID-${randomUUID()}`;
      const outcomes = await Promise.all([
        ingestCredit(orgId, credit(uid)),
        ingestCredit(orgId, credit(uid)),
      ]);
      expect(outcomes.map((o) => o.kind).sort()).toEqual([
        "created_credit_note",
        "linked",
      ]);
      const made = await creditsOf(orgId);
      expect(made).toHaveLength(1);
      const rows = await rowsOf(orgId);
      expect(rows.every((r) => r.documentId === made[0].id)).toBe(true);
    }
  }, 120_000);

  describe("without the organisation's turn (RACE-6)", () => {
    beforeAll(() => {
      lockOff.on = true;
    });
    afterAll(() => {
      lockOff.on = false;
    });

    it("RACE-6: two MARKs of one UID: the unique index decides, one expense, both rows linked, no error (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const orgId = await newOrg();
        const sourceUid = `UID-${randomUUID()}`;
        const settled = await Promise.allSettled([
          ingestSourceRecord(orgId, record({ sourceUid })),
          ingestSourceRecord(orgId, record({ sourceUid })),
        ]);

        expectAllFulfilled(settled);
        // A row that lost a waiting record to the other is settled by the next repair.
        for (const row of await rowsOf(orgId)) {
          if (row.status === INBOX_ITEM_STATUS.UNMATCHED) {
            await resumeSourceRecord(orgId, row.id);
          }
        }
        const made = await liveOf(orgId);
        expect(made).toHaveLength(1);
        const rows = await rowsOf(orgId);
        expect(rows.every((r) => r.documentId === made[0].id)).toBe(true);
      }
    }, 120_000);

    it("RACE-6 (a): the second record has another amount: one expense, that row waits with a card", async () => {
      for (let i = 0; i < 10; i += 1) {
        const orgId = await newOrg();
        const sourceUid = `UID-${randomUUID()}`;
        const settled = await Promise.allSettled([
          ingestSourceRecord(orgId, record({ sourceUid, amount: "124.00" })),
          ingestSourceRecord(orgId, record({ sourceUid, amount: "200.00" })),
        ]);
        expectAllFulfilled(settled);

        for (const row of await rowsOf(orgId)) {
          if (row.status === INBOX_ITEM_STATUS.UNMATCHED) {
            await resumeSourceRecord(orgId, row.id);
          }
        }
        expect(await liveOf(orgId)).toHaveLength(1);
        const rows = await rowsOf(orgId);
        const waiting = rows.filter(
          (r) => r.status === INBOX_ITEM_STATUS.UNMATCHED,
        );
        expect(waiting).toHaveLength(1);
        expect(
          (await flagsOf(orgId)).filter((f) => f.inboxItemId === waiting[0].id)
            .length,
        ).toBeGreaterThanOrEqual(1);
      }
    }, 120_000);

    it("RACE-6 (b): two waiting records of one document settle at once: no deadlock, one expense, both linked (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const orgId = await newOrg();
        for (const ref of [`mail-${randomUUID()}`, `mail-${randomUUID()}`]) {
          const out = await ingestSourceRecord(
            orgId,
            record({ source: "mailbox" as const, externalRef: ref }),
            { manualOnly: true },
          );
          expect(out.kind).toBe("unmatched");
        }
        const ids = (await rowsOf(orgId)).map((r) => r.id);

        const t0 = performance.now();
        const settled = await Promise.allSettled(
          ids.map((id) => resumeSourceRecord(orgId, id)),
        );
        expect(performance.now() - t0).toBeLessThan(10_000);
        expectAllFulfilled(settled);
        const made = await liveOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every((r) => r.documentId === made[0].id),
        ).toBe(true);
      }
    }, 120_000);

    it("RACE-10b: two MARKs of one UID, one invoice: the loser fails on the number, its repair links it by UID (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const uid = `UID-${randomUUID()}`;
        const docs = [sale(uid), sale(uid)];
        const t0 = performance.now();
        const settled = await Promise.allSettled(
          docs.map((d) => ingestSale(orgId, d)),
        );
        expect(performance.now() - t0).toBeLessThan(10_000);
        for (const s of settled) {
          if (s.status === "rejected") {
            expect(String(s.reason)).toMatch(/number_conflict/);
          }
        }
        for (const row of await rowsOf(orgId)) {
          if (row.status !== INBOX_ITEM_STATUS.UNMATCHED) continue;
          const doc = docs.find((d) => d.mark === row.externalRef)!;
          await resumeSourceRecord(orgId, row.id, {
            buildInvoice: async (r) => ({
              invoiceId: (await buildSaleDocument(db, orgId, r, doc, "invoice"))
                .documentId,
            }),
          });
        }
        const made = await invoicesOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every((r) => r.documentId === made[0].id),
        ).toBe(true);
      }
    }, 120_000);

    it("RACE-10b (credit note): two MARKs of one UID, one credit note: the loser fails on the number, its repair links it by UID (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const uid = `UID-${randomUUID()}`;
        const docs = [credit(uid), credit(uid)];
        const t0 = performance.now();
        const settled = await Promise.allSettled(
          docs.map((d) => ingestCredit(orgId, d)),
        );
        expect(performance.now() - t0).toBeLessThan(10_000);
        for (const s of settled) {
          if (s.status === "rejected") {
            expect(String(s.reason)).toMatch(/number_conflict/);
          }
        }
        for (const row of await rowsOf(orgId)) {
          if (row.status !== INBOX_ITEM_STATUS.UNMATCHED) continue;
          const doc = docs.find((d) => d.mark === row.externalRef)!;
          await resumeSourceRecord(orgId, row.id, {
            buildCreditNote: async (r) => ({
              creditNoteId: (
                await buildSaleDocument(db, orgId, r, doc, "credit_note")
              ).documentId,
            }),
          });
        }
        const made = await creditsOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every((r) => r.documentId === made[0].id),
        ).toBe(true);
      }
    }, 120_000);
  });

  /** An older expense (A-77) and a later record with no number, ingested: the draft, its card. */
  async function suggestion(orgId: string, over: Record<string, unknown> = {}) {
    await ingestSourceRecord(
      orgId,
      record({ documentNumber: "A-77", issueDate: "2026-03-07" }),
    );
    await ingestSourceRecord(
      orgId,
      record({
        documentNumber: null,
        amount: "124.00",
        issueDate: "2026-03-10",
        ...over,
      }),
    );
    const [flag] = await db
      .select()
      .from(documentFlags)
      .where(
        and(
          eq(documentFlags.orgId, orgId),
          eq(documentFlags.kind, "suggested_match"),
        ),
      );
    return flag;
  }

  /** A person's edit of the amounts, under the bill's lock as a save takes it. */
  const savedByPerson = (orgId: string, billId: string) =>
    db.transaction(async (tx) => {
      await lockDocuments(tx as never, orgId, [billId]);
      const [bill] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(eq(documents.id, billId));
      if (bill.status === "void") return "gone";
      await editedByPerson(tx as never, orgId, billId);
      return "done";
    });

  /** A person voids the bill; a merge may have voided it first. */
  const voided = (orgId: string, billId: string) =>
    voidedByPerson(db as never, orgId, billId).catch(async (err: unknown) => {
      const bill = (await billsOf(orgId)).find((b) => b.id === billId);
      if (bill?.status !== "void") throw err;
    });

  describe("suggestion cards", () => {
    it("RACE-21: Same document next to a save of the new expense: refused as edited, or the save finds it gone (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await suggestion(orgId);
        const [saved, resolved] = await Promise.all([
          savedByPerson(orgId, flag.documentId!),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        const left = await liveOf(orgId);
        if (resolved.kind === "resolved") {
          expect(saved).toBe("gone");
          expect(left).toHaveLength(1);
        } else {
          expect(resolved).toEqual({
            kind: "unsupported",
            reason: "draft_edited",
          });
          expect(saved).toBe("done");
          expect(left).toHaveLength(2);
        }
      }
    }, 120_000);

    it("RACE-22: Same document next to the delete of the new or the older expense: no orphan, no deadlock (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await suggestion(orgId);
        const victim = i % 2 === 0 ? flag.documentId! : flag.relatedDocumentId!;
        const [, resolved] = await Promise.all([
          voided(orgId, victim),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        // The void came first: the card is gone with it, or the merge refuses.
        if (resolved.kind !== "resolved") {
          expect(resolved.kind).toBe("unsupported");
          expect(["already_settled", "merge_refused"]).toContain(
            (resolved as { reason?: string }).reason,
          );
        }
        // Either way the void leaves nothing to ask about the pair.
        expect(
          (await flagsOf(orgId)).filter((f) => f.status === "open"),
        ).toEqual([]);
        const ids = (await liveOf(orgId)).map((e) => e.id);
        for (const row of await db
          .select()
          .from(inboxItems)
          .where(eq(inboxItems.orgId, orgId))) {
          // A voided bill keeps its records, ignored: no sync books it again.
          if (row.documentId && row.status !== INBOX_ITEM_STATUS.IGNORED) {
            expect(ids).toContain(row.documentId);
          }
        }
      }
    }, 120_000);

    it("RACE-24: a booking next to the delete of the older expense: the draft books, no foreign key error (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        await ingestSourceRecord(
          orgId,
          record({ documentNumber: "A-77", issueDate: "2026-03-07" }),
        );
        const [older] = await liveOf(orgId);
        const [, outcome] = await Promise.all([
          voided(orgId, older.id),
          ingestSourceRecord(
            orgId,
            record({
              documentNumber: null,
              amount: "124.00",
              issueDate: "2026-03-10",
            }),
          ),
        ]);
        expect(["created", "flagged"]).toContain(outcome.kind);
        const flags = await db
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.orgId, orgId));
        expect(flags.length).toBeLessThanOrEqual(1);
        const ids = (await billsOf(orgId)).map((e) => e.id);
        for (const f of flags) expect(ids).toContain(f.relatedDocumentId);
      }
    }, 120_000);

    it("RACE-25: two suggestions on one older expense settled at once: both resolve, one expense is left (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const first = await suggestion(orgId);
        await ingestSourceRecord(
          orgId,
          record({
            documentNumber: null,
            amount: "124.00",
            issueDate: "2026-03-04",
          }),
        );
        const flags = await db
          .select()
          .from(documentFlags)
          .where(
            and(
              eq(documentFlags.orgId, orgId),
              eq(documentFlags.status, "open"),
            ),
          );
        expect(flags.length).toBeGreaterThanOrEqual(2);
        const results = await Promise.all(
          flags.map((f) => resolveFlag(orgId, f.id, "same_document")),
        );
        expect(results.map((r) => r.kind)).toEqual(
          results.map(() => "resolved"),
        );
        expect(await liveOf(orgId)).toHaveLength(1);
        expect(first.relatedDocumentId).toBeTruthy();
      }
    }, 120_000);

    /** Two bills and a card with no record behind it. */
    async function typedSuggestion(orgId: string) {
      for (const documentNumber of ["A-77", "A-78"]) {
        await ingestSourceRecord(orgId, record({ documentNumber }));
      }
      const [older, newer] = await liveOf(orgId);
      const [flag] = await db
        .insert(documentFlags)
        .values({
          orgId,
          kind: "suggested_match",
          documentId: newer.id,
          relatedDocumentId: older.id,
          detailJson: { reason: "suggested" },
        })
        .returning();
      return flag;
    }

    it("RACE-36: two Same document on one typed card: one resolved, one already settled, one expense left (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await typedSuggestion(orgId);
        const results = await Promise.all([
          resolveFlag(orgId, flag.id, "same_document"),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        expect(results.map((r) => r.kind).sort()).toEqual([
          "resolved",
          "unsupported",
        ]);
        expect(results).toContainEqual({
          kind: "unsupported",
          reason: "already_settled",
        });
        expect(await liveOf(orgId)).toHaveLength(1);
      }
    }, 120_000);

    it("RACE-37: Same document next to a save of the typed expense: refused as edited, or the save finds it gone (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await typedSuggestion(orgId);
        const [saved, resolved] = await Promise.all([
          savedByPerson(orgId, flag.documentId!),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        const left = await liveOf(orgId);
        if (resolved.kind === "resolved") {
          expect(saved).toBe("gone");
          expect(left).toHaveLength(1);
        } else {
          expect(resolved).toEqual({
            kind: "unsupported",
            reason: "draft_edited",
          });
          expect(saved).toBe("done");
          expect(left).toHaveLength(2);
        }
      }
    }, 120_000);

    it("RACE-S16: two raises of one card kind on one record leave one open card (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await suggestion(orgId);
        const doc = {
          id: flag.inboxItemId!,
          amount: "90.00",
          reason: "no_date" as const,
        };
        const target = {
          type: "expense" as const,
          id: flag.relatedDocumentId!,
        };
        const ids = await Promise.all([
          createFlag(db, orgId, "possible_duplicate", target, doc),
          createFlag(db, orgId, "possible_duplicate", target, doc),
        ]);
        expect(ids[0]).toBe(ids[1]);
        const open = await db
          .select()
          .from(documentFlags)
          .where(
            and(
              eq(documentFlags.orgId, orgId),
              eq(documentFlags.kind, "possible_duplicate"),
              eq(documentFlags.status, "open"),
            ),
          );
        expect(open).toHaveLength(1);
      }
    }, 120_000);
  });

  // One lock order: the document, then its records, then the card. Each case
  // pairs two writers that took the same two locks in opposite orders before.
  describe("one lock order", () => {
    const attach = (orgId: string, rowId: string) =>
      storeAndAttachFile(
        orgId,
        rowId,
        Buffer.from("race"),
        "race.pdf",
        "application/pdf",
      );
    const existingTargets = async (orgId: string) => {
      const ids = new Set((await liveOf(orgId)).map((e) => e.id));
      for (const row of await rowsOf(orgId)) {
        if (row.documentId) expect(ids).toContain(row.documentId);
      }
    };
    /**
     * "Use myDATA values" as the dialog sends it, for the amounts the expense
     * has now. Await this before the race: the other call may delete the expense.
     */
    async function prepareOverwrite(
      orgId: string,
      flagId: string,
      expenseId: string,
    ) {
      const userId = randomUUID();
      await db
        .insert(users)
        .values({ id: userId, email: `${userId}@example.test`, name: "U" });
      const e = (await billsOf(orgId)).find((b) => b.id === expenseId)!;
      return () =>
        resolveFlag(orgId, flagId, "use_source", fillOf(e.total, e.taxAmount), {
          userId,
          expected: {
            expenseTotal: e.total,
            expenseVat: e.taxAmount,
            recordTotal: e.total,
            recordVat: e.taxAmount,
          },
        });
    }
    /** A suggestion card, and an open amount_mismatch card on the same draft and record. */
    async function mismatchOnDraft(orgId: string, over = {}) {
      const suggested = await suggestion(orgId, over);
      const [card] = await db
        .insert(documentFlags)
        .values({
          orgId,
          kind: "amount_mismatch",
          documentId: suggested.documentId,
          inboxItemId: suggested.inboxItemId,
          detailJson: { reason: "values_differ" },
        })
        .returning();
      return { suggested, card };
    }

    it("RACE-26: Use myDATA values next to Same document on the draft: no deadlock, no orphan (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const { suggested, card } = await mismatchOnDraft(orgId);
        const overwrite = await prepareOverwrite(
          orgId,
          card.id,
          suggested.documentId!,
        );
        const settled = await Promise.allSettled([
          overwrite(),
          resolveFlag(orgId, suggested.id, "same_document"),
        ]);
        expectAllFulfilled(settled);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-26 (in turn): Use myDATA values after Same document removed the draft: it settles on the expense that stays", async () => {
      const orgId = await newOrg();
      const { suggested, card } = await mismatchOnDraft(orgId);
      const overwrite = await prepareOverwrite(
        orgId,
        card.id,
        suggested.documentId!,
      );

      const merged = await resolveFlag(orgId, suggested.id, "same_document");

      expect(merged.kind).toBe("resolved");
      // The open card moved to the older expense with the record.
      expect(await overwrite()).toEqual({ kind: "resolved" });
      const left = await liveOf(orgId);
      expect(left.map((e) => e.id)).toEqual([suggested.relatedDocumentId]);
    }, 30_000);

    it("RACE-27: a file attached next to Same document: no deadlock, the file ends on one expense (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const suggested = await suggestion(orgId);
        const settled = await Promise.allSettled([
          attach(orgId, suggested.inboxItemId!),
          resolveFlag(orgId, suggested.id, "same_document"),
        ]);
        expectAllFulfilled(settled);
        const held = await db
          .select()
          .from(documentAttachments)
          .where(eq(documentAttachments.orgId, orgId));
        expect(held).toHaveLength(1);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-27: a file that arrives while its two bills are merged goes to the bill that stays", async () => {
      const orgId = await newOrg();
      const suggested = await suggestion(orgId);
      const merged = Promise.withResolvers<number>();
      const commit = Promise.withResolvers<void>();
      // "Same document", stopped just before it commits.
      const merge = db.transaction(async (tx) => {
        await takeOrgTurn(tx as never, orgId);
        const result = await mergeSuggestedBills(tx as never, orgId, {
          id: suggested.id,
          documentId: suggested.documentId!,
          relatedDocumentId: suggested.relatedDocumentId!,
        });
        expect(result).toEqual({ kind: "resolved" });
        merged.resolve(await backendPid(tx as never));
        await commit.promise;
      });
      const holder = await merged.promise;

      const attached = attach(orgId, suggested.inboxItemId!);
      await waitUntilBlockedBy(db as never, holder);
      commit.resolve();
      await merge;

      expect(await attached).toBe("attached");
      const held = await db
        .select({ documentId: documentAttachments.documentId })
        .from(documentAttachments)
        .where(eq(documentAttachments.orgId, orgId));
      expect(held).toEqual([{ documentId: suggested.relatedDocumentId }]);
    }, 30_000);

    it("RACE-29: a sibling record ingested next to Same document on its expense: no deadlock, rows add up (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const orgId = await newOrg();
        const uid = `UID-${randomUUID()}`;
        const suggested = await suggestion(orgId, { sourceUid: uid });
        const settled = await Promise.allSettled([
          resolveFlag(orgId, suggested.id, "same_document"),
          ingestSourceRecord(
            orgId,
            record({
              sourceUid: uid,
              documentNumber: null,
              amount: "124.00",
              issueDate: "2026-03-10",
            }),
          ),
        ]);
        expectAllFulfilled(settled);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-31: Keep mine next to Same document on the same expense: no deadlock, one expense is left (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const suggested = await suggestion(orgId);
        const [waiting] = await db
          .insert(inboxItems)
          .values({
            orgId,
            kind: "bill",
            source: "mydata_received" as const,
            direction: "purchase",
            externalRef: `RACE-${randomUUID()}`,
            amount: "90.00",
            currency: "EUR",
            issueDate: "2026-03-10",
          })
          .returning();
        const [keep] = await db
          .insert(documentFlags)
          .values({
            orgId,
            kind: "amount_mismatch",
            documentId: suggested.documentId,
            inboxItemId: waiting.id,
            detailJson: { reason: "values_differ" },
          })
          .returning();
        const settled = await Promise.allSettled([
          resolveFlag(orgId, keep.id, "keep"),
          resolveFlag(orgId, suggested.id, "same_document"),
        ]);
        expectAllFulfilled(settled);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-33: Not a duplicate next to It is a duplicate on one card: no deadlock, rows add up (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const { orgId, flagId } = await flaggedSibling();
        const settled = await Promise.allSettled([
          resolveFlag(orgId, flagId, "not_duplicate"),
          resolveFlag(orgId, flagId, "duplicate", fillOf("124.00", "24.00")),
        ]);
        expectAllFulfilled(settled);
        expect([1, 2]).toContain((await liveOf(orgId)).length);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-34: Use myDATA values next to Keep mine on one card: no deadlock, one wins (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const { orgId, flagId } = await mismatchCard();
        const [flag] = await db
          .select()
          .from(documentFlags)
          .where(eq(documentFlags.id, flagId));
        const overwrite = await prepareOverwrite(
          orgId,
          flagId,
          flag.documentId!,
        );
        const settled = await Promise.allSettled([
          overwrite(),
          resolveFlag(orgId, flagId, "keep"),
        ]);
        expectAllFulfilled(settled);
        await existingTargets(orgId);
      }
    }, 120_000);
  });
});
