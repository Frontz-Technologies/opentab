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
  contacts,
  CREDIT_NOTE_STATUS,
  creditNotes,
  documentFlags,
  expenseAttachments,
  expenses,
  inboundDocuments,
  invoices,
  INVOICE_STATUS,
  INBOUND_DOCUMENT_STATUS,
  organisations,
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
vi.mock("@/lib/documents/lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/documents/lock")>();
  return {
    ...actual,
    withOrgLock: <T>(orgId: string, fn: () => Promise<T>) =>
      lockOff.on ? fn() : actual.withOrgLock(orgId, fn),
  };
});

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
import { getSession } from "@/lib/session";
import {
  applyChecked,
  ingestSourceRecord,
  resolveFlag,
  resumeSourceRecord,
  storeAndAttachFile,
} from "@/lib/documents";
import { NestedOrgLockError, withOrgLock } from "@/lib/documents/lock";
import { createFlag } from "@/lib/documents/create-flag";
import { lockExpense, prepareDraftExpense } from "@/lib/expenses";
import { typedDoc } from "@/app/(app)/expenses/typed-expense";

const mydata = "../lib/country/providers/gr/integrations/mydata/inbound";
const { toSourceRecord } = await import(`${mydata}/mapper`);
const { buildExternalInvoice } = await import(`${mydata}/issued-builder`);
const { buildExternalCreditNote } = await import(`${mydata}/credit-builder`);
const { deleteCreditNoteRow } =
  await import("@/lib/invoicing/delete-credit-note");
const { deleteInvoice } = await import("@/app/(app)/invoices/actions");
const { deleteExpense } = await import("@/app/(app)/expenses/actions");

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

  it("AC-2: no number on either record: both are booked and one suggestion card names the older (20 rounds)", async () => {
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

      expect(await expensesOf(orgId)).toHaveLength(2);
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

  /** An amount_mismatch card: a second record of one UID with another amount. */
  async function mismatchCard() {
    const { orgId, uid, flagId } = await flaggedSibling();
    await db
      .update(documentFlags)
      .set({ kind: "amount_mismatch" })
      .where(eq(documentFlags.id, flagId));
    return { orgId, uid, flagId };
  }

  it("RACE-20: Keep mine clicked twice at once: one resolved, one not_found, the record linked once (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const { orgId, flagId } = await mismatchCard();
      const started = Date.now();
      const results = await Promise.all([
        resolveFlag(orgId, flagId, "keep"),
        resolveFlag(orgId, flagId, "keep"),
      ]);

      expect(Date.now() - started).toBeLessThan(10_000);
      expect(results.map((r) => r.kind).sort()).toEqual([
        "not_found",
        "resolved",
      ]);
      const rows = await rowsOf(orgId);
      const entered = rows.filter((r) => r.linkMethod === "entered");
      expect(entered).toHaveLength(1);
      expect(await expensesOf(orgId)).toHaveLength(1);
    }
  }, 120_000);

  it("RACE-23: Keep mine while a sibling record of the UID is ingested: no deadlock, one link (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { orgId, uid, flagId } = await mismatchCard();
      const started = Date.now();
      const [clicked] = await Promise.all([
        resolveFlag(orgId, flagId, "keep"),
        ingestSourceRecord(orgId, record({ sourceUid: uid, amount: "150.00" })),
      ]);

      expect(Date.now() - started).toBeLessThan(10_000);
      expect(clicked.kind).toBe("resolved");
      expect(await expensesOf(orgId)).toHaveLength(1);
      const entered = (await rowsOf(orgId)).filter(
        (r) => r.linkMethod === "entered",
      );
      expect(entered).toHaveLength(1);
      // The sibling is never lost: matched, or waiting with an open card.
      const flags = await flagsOf(orgId);
      for (const row of await rowsOf(orgId)) {
        expect(
          row.status === INBOUND_DOCUMENT_STATUS.MATCHED ||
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

  const rowsOf = (orgId: string) =>
    db.select().from(inboundDocuments).where(eq(inboundDocuments.orgId, orgId));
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
      const made = await expensesOf(orgId);
      expect(made).toHaveLength(1);
      const rows = await rowsOf(orgId);
      expect(rows.map((r) => r.status)).toEqual([
        INBOUND_DOCUMENT_STATUS.MATCHED,
        INBOUND_DOCUMENT_STATUS.MATCHED,
      ]);
      expect(rows.every((r) => r.matchedExpenseId === made[0].id)).toBe(true);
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
      buildInvoice: (r) => buildExternalInvoice(orgId, r, doc),
    });
  const invoicesOf = (orgId: string) =>
    db.select().from(invoices).where(eq(invoices.orgId, orgId));
  async function typedInvoice(
    orgId: string,
    status: number = INVOICE_STATUS.SENT,
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Race client" })
      .returning();
    const [row] = await db
      .insert(invoices)
      .values({
        orgId,
        contactId: contact.id,
        status,
        invoiceNumber: "A 0040",
        issueDate: new Date().getUTCFullYear() + "-03-10",
        contactName: "Race client",
        contactVatNumber: "987654321",
        total: "124.00",
        taxAmount: "24.00",
      })
      .returning();
    return row;
  }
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
      buildCreditNote: (r) => buildExternalCreditNote(orgId, r, doc),
    });
  const creditsOf = (orgId: string) =>
    db.select().from(creditNotes).where(eq(creditNotes.orgId, orgId));
  async function typedCredit(
    orgId: string,
    status: number = CREDIT_NOTE_STATUS.SENT,
  ) {
    const [contact] = await db
      .insert(contacts)
      .values({ orgId, displayName: "Race client" })
      .returning();
    const [row] = await db
      .insert(creditNotes)
      .values({
        orgId,
        contactId: contact.id,
        status,
        creditNoteNumber: "A 0040",
        issueDate: new Date().getUTCFullYear() + "-03-10",
        contactName: "Race client",
        contactVatNumber: "987654321",
        reason: "correction",
        total: "124.00",
        taxAmount: "24.00",
      })
      .returning();
    return row;
  }
  // The link waits on a row lock, which nothing outside the database can observe.
  // eslint-disable-next-line no-restricted-syntax -- a fixed pause lets the record reach the lock
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("RACE-9: an invoice edited while the link waits for its lock is flagged, never linked (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const typed = await typedInvoice(orgId);
      const t0 = Date.now();
      let waiting!: ReturnType<typeof ingestSale>;
      await db.transaction(async (tx) => {
        await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(eq(invoices.id, typed.id))
          .for("update");
        // The record decides to link, then waits for the lock held here.
        waiting = ingestSale(orgId, sale(`UID-${randomUUID()}`));
        waiting.catch(() => undefined);
        await sleep(300);
        await tx
          .update(invoices)
          .set({ total: "130.00" })
          .where(eq(invoices.id, typed.id));
      });
      expect((await waiting).kind).toBe("flagged");
      expect(Date.now() - t0).toBeLessThan(10_000);
      const [row] = await rowsOf(orgId);
      expect(row).toMatchObject({
        matchedInvoiceId: null,
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      });
      expect(await flagsOf(orgId)).toMatchObject([{ kind: "number_conflict" }]);
    }
  }, 120_000);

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
      expect(rows.every((r) => r.matchedInvoiceId === made[0].id)).toBe(true);
    }
  }, 120_000);

  it("RACE-19: a link next to the delete of a draft invoice leaves no linked record without an invoice (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const typed = await typedInvoice(orgId, INVOICE_STATUS.DRAFT);
      vi.mocked(getSession).mockResolvedValue({
        org: { id: orgId },
        user: { id: randomUUID() },
      } as never);
      const t0 = Date.now();
      const settled = await Promise.allSettled([
        ingestSale(orgId, sale(`UID-${randomUUID()}`)),
        deleteInvoice(typed.id),
      ]);
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(settled[0].status).toBe("fulfilled");
      const left = await invoicesOf(orgId);
      for (const row of await rowsOf(orgId)) {
        if (row.status !== INBOUND_DOCUMENT_STATUS.MATCHED) continue;
        expect(left.some((inv) => inv.id === row.matchedInvoiceId)).toBe(true);
      }
    }
  }, 120_000);

  it("RACE-9 (credit note): a credit note edited while the link waits for its lock is flagged, never linked (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const orgId = await newOrg();
      const typed = await typedCredit(orgId);
      const t0 = Date.now();
      let waiting!: ReturnType<typeof ingestCredit>;
      await db.transaction(async (tx) => {
        await tx
          .select({ id: creditNotes.id })
          .from(creditNotes)
          .where(eq(creditNotes.id, typed.id))
          .for("update");
        waiting = ingestCredit(orgId, credit(`UID-${randomUUID()}`));
        waiting.catch(() => undefined);
        await sleep(300);
        await tx
          .update(creditNotes)
          .set({ total: "130.00" })
          .where(eq(creditNotes.id, typed.id));
      });
      expect((await waiting).kind).toBe("flagged");
      expect(Date.now() - t0).toBeLessThan(10_000);
      const [row] = await rowsOf(orgId);
      expect(row).toMatchObject({
        matchedCreditNoteId: null,
        status: INBOUND_DOCUMENT_STATUS.UNMATCHED,
      });
      expect(await flagsOf(orgId)).toMatchObject([{ kind: "number_conflict" }]);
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
      expect(rows.every((r) => r.matchedCreditNoteId === made[0].id)).toBe(
        true,
      );
    }
  }, 120_000);

  it("RACE-18: a link next to the delete of a credit note leaves no linked record without a credit note (20 rounds)", async () => {
    let deletedRounds = 0;
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const typed = await typedCredit(orgId, CREDIT_NOTE_STATUS.DRAFT);
      const t0 = Date.now();
      const settled = await Promise.allSettled([
        ingestCredit(orgId, credit(`UID-${randomUUID()}`)),
        deleteCreditNoteRow(orgId, typed.id),
      ]);
      expect(Date.now() - t0).toBeLessThan(10_000);
      expectAllFulfilled(settled);
      const left = await creditsOf(orgId);
      if (!left.some((c) => c.id === typed.id)) deletedRounds += 1;
      for (const row of await rowsOf(orgId)) {
        if (row.status !== INBOUND_DOCUMENT_STATUS.MATCHED) continue;
        expect(left.some((c) => c.id === row.matchedCreditNoteId)).toBe(true);
      }
    }
    // The delete must win in some rounds, or the lock order is never tried.
    expect(deletedRounds).toBeGreaterThan(0);
  }, 120_000);

  it("RACE-19b: an invoice issued while it is deleted is never deleted after the issue (20 rounds)", async () => {
    for (let i = 0; i < 20; i += 1) {
      const orgId = await newOrg();
      const typed = await typedInvoice(orgId, INVOICE_STATUS.DRAFT);
      vi.mocked(getSession).mockResolvedValue({
        org: { id: orgId },
        user: { id: randomUUID() },
      } as never);
      const [result] = await Promise.all([
        deleteInvoice(typed.id),
        db
          .update(invoices)
          .set({ status: INVOICE_STATUS.SENT })
          .where(eq(invoices.id, typed.id)),
      ]);
      const left = await invoicesOf(orgId);
      // Deleted only if the delete took the lock while it was still a draft.
      expect(left.length === 0).toBe(result.success);
      if (left.length > 0) expect(left[0].status).toBe(INVOICE_STATUS.SENT);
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
          if (row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED) {
            await resumeSourceRecord(orgId, row.id);
          }
        }
        const made = await expensesOf(orgId);
        expect(made).toHaveLength(1);
        const rows = await rowsOf(orgId);
        expect(rows.every((r) => r.matchedExpenseId === made[0].id)).toBe(true);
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
          if (row.status === INBOUND_DOCUMENT_STATUS.UNMATCHED) {
            await resumeSourceRecord(orgId, row.id);
          }
        }
        expect(await expensesOf(orgId)).toHaveLength(1);
        const rows = await rowsOf(orgId);
        const waiting = rows.filter(
          (r) => r.status === INBOUND_DOCUMENT_STATUS.UNMATCHED,
        );
        expect(waiting).toHaveLength(1);
        expect(
          (await flagsOf(orgId)).filter(
            (f) => f.inboundDocumentId === waiting[0].id,
          ).length,
        ).toBeGreaterThanOrEqual(1);
      }
    }, 120_000);

    it("RACE-6 (b): two waiting records of one document settle at once: no deadlock, one expense, both linked (10 rounds)", async () => {
      for (let i = 0; i < 10; i += 1) {
        const orgId = await newOrg();
        for (const ref of [`mail-${randomUUID()}`, `mail-${randomUUID()}`]) {
          const out = await ingestSourceRecord(
            orgId,
            record({ source: "mailbox", externalRef: ref }),
            { manualOnly: true },
          );
          expect(out.kind).toBe("unmatched");
        }
        const ids = (await rowsOf(orgId)).map((r) => r.id);

        const t0 = Date.now();
        const settled = await Promise.allSettled(
          ids.map((id) => resumeSourceRecord(orgId, id)),
        );
        expect(Date.now() - t0).toBeLessThan(10_000);
        expectAllFulfilled(settled);
        const made = await expensesOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every((r) => r.matchedExpenseId === made[0].id),
        ).toBe(true);
      }
    }, 120_000);

    it("RACE-10b: two MARKs of one UID, one invoice: the loser fails on the number, its repair links it by UID (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const uid = `UID-${randomUUID()}`;
        const docs = [sale(uid), sale(uid)];
        const t0 = Date.now();
        const settled = await Promise.allSettled(
          docs.map((d) => ingestSale(orgId, d)),
        );
        expect(Date.now() - t0).toBeLessThan(10_000);
        for (const s of settled) {
          if (s.status === "rejected") {
            expect(String(s.reason)).toMatch(/number_conflict/);
          }
        }
        for (const row of await rowsOf(orgId)) {
          if (row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED) continue;
          const doc = docs.find((d) => d.mark === row.externalRef)!;
          await resumeSourceRecord(orgId, row.id, {
            buildInvoice: (r) => buildExternalInvoice(orgId, r, doc),
          });
        }
        const made = await invoicesOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every((r) => r.matchedInvoiceId === made[0].id),
        ).toBe(true);
      }
    }, 120_000);

    it("RACE-10b (credit note): two MARKs of one UID, one credit note: the loser fails on the number, its repair links it by UID (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const uid = `UID-${randomUUID()}`;
        const docs = [credit(uid), credit(uid)];
        const t0 = Date.now();
        const settled = await Promise.allSettled(
          docs.map((d) => ingestCredit(orgId, d)),
        );
        expect(Date.now() - t0).toBeLessThan(10_000);
        for (const s of settled) {
          if (s.status === "rejected") {
            expect(String(s.reason)).toMatch(/number_conflict/);
          }
        }
        for (const row of await rowsOf(orgId)) {
          if (row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED) continue;
          const doc = docs.find((d) => d.mark === row.externalRef)!;
          await resumeSourceRecord(orgId, row.id, {
            buildCreditNote: (r) => buildExternalCreditNote(orgId, r, doc),
          });
        }
        const made = await creditsOf(orgId);
        expect(made).toHaveLength(1);
        expect(
          (await rowsOf(orgId)).every(
            (r) => r.matchedCreditNoteId === made[0].id,
          ),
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

  /** What a save or a delete of an expense does first: take its lock. */
  const underLock = (
    orgId: string,
    expenseId: string,
    work: (tx: Parameters<typeof lockExpense>[0]) => Promise<void>,
  ) =>
    db.transaction(async (tx) => {
      if (!(await lockExpense(tx, orgId, expenseId))) return "gone";
      await work(tx);
      return "done";
    });

  describe("suggestion cards", () => {
    it("RACE-21: Same document next to a save of the new expense: refused as edited, or the save finds it gone (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await suggestion(orgId);
        const [saved, resolved] = await Promise.all([
          underLock(orgId, flag.expenseId!, async (tx) => {
            await tx
              .update(expenses)
              .set({ updatedAt: new Date(Date.now() + 60_000) })
              .where(eq(expenses.id, flag.expenseId!));
          }),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        const left = await expensesOf(orgId);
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
        const victim = i % 2 === 0 ? flag.expenseId! : flag.relatedExpenseId!;
        const [, resolved] = await Promise.all([
          underLock(orgId, victim, async (tx) => {
            await tx.delete(expenses).where(eq(expenses.id, victim));
          }),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        expect(["resolved", "not_found"]).toContain(resolved.kind);
        const ids = (await expensesOf(orgId)).map((e) => e.id);
        for (const row of await db
          .select()
          .from(inboundDocuments)
          .where(eq(inboundDocuments.orgId, orgId))) {
          if (row.matchedExpenseId) expect(ids).toContain(row.matchedExpenseId);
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
        const [older] = await expensesOf(orgId);
        const [, outcome] = await Promise.all([
          underLock(orgId, older.id, async (tx) => {
            await tx.delete(expenses).where(eq(expenses.id, older.id));
          }),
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
        const ids = (await expensesOf(orgId)).map((e) => e.id);
        for (const f of flags) expect(ids).toContain(f.relatedExpenseId);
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
        expect(await expensesOf(orgId)).toHaveLength(1);
        expect(first.relatedExpenseId).toBeTruthy();
      }
    }, 120_000);

    /** An older expense (A-77) and a typed one with no number: the typed expense and its card. */
    async function typedSuggestion(orgId: string) {
      await ingestSourceRecord(
        orgId,
        record({ documentNumber: "A-77", issueDate: "2026-03-07" }),
      );
      const prepared = await prepareDraftExpense(db, orgId, {
        categoryId: "",
        expenseDate: "2026-03-10",
        currencyCode: "EUR",
        usesInclusiveTax: false,
        supplierInvoiceNumber: "",
        contactName: "Supplier SA",
        contactVatNumber: "123456789",
        paymentDate: "",
        description: "",
        notes: "",
        items: [
          {
            sortOrder: 0,
            name: "Item",
            description: "",
            quantity: "1",
            unitPrice: "100.00",
            taxRate: "24.00",
          },
        ],
      });
      const saved = await applyChecked(
        db,
        orgId,
        typedDoc(orgId, prepared, "GR"),
        {
          idempotencyKey: `form:${randomUUID()}`,
          separate: false,
        },
      );
      expect(saved.kind).toBe("saved");
      const [flag] = await db
        .select()
        .from(documentFlags)
        .where(
          and(
            eq(documentFlags.orgId, orgId),
            eq(documentFlags.kind, "suggested_match"),
          ),
        );
      expect(flag.inboundDocumentId).toBeNull();
      return flag;
    }

    it("RACE-36: two Same document on one typed card: one resolved, one not_found, one expense left (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await typedSuggestion(orgId);
        const results = await Promise.all([
          resolveFlag(orgId, flag.id, "same_document"),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        expect(results.map((r) => r.kind).sort()).toEqual([
          "not_found",
          "resolved",
        ]);
        expect(await expensesOf(orgId)).toHaveLength(1);
      }
    }, 120_000);

    it("RACE-37: Same document next to a save of the typed expense: refused as edited, or the save finds it gone (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const flag = await typedSuggestion(orgId);
        const [saved, resolved] = await Promise.all([
          underLock(orgId, flag.expenseId!, async (tx) => {
            await tx
              .update(expenses)
              .set({ updatedAt: new Date(Date.now() + 60_000) })
              .where(eq(expenses.id, flag.expenseId!));
          }),
          resolveFlag(orgId, flag.id, "same_document"),
        ]);
        const left = await expensesOf(orgId);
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
          id: flag.inboundDocumentId!,
          amount: "90.00",
          reason: "no_date" as const,
        };
        const target = { type: "expense" as const, id: flag.relatedExpenseId! };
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
    const asUser = (orgId: string) =>
      vi.mocked(getSession).mockResolvedValue({
        org: { id: orgId },
        user: { id: randomUUID() },
      } as never);
    const attach = (orgId: string, rowId: string) =>
      storeAndAttachFile(
        orgId,
        rowId,
        Buffer.from("race"),
        "race.pdf",
        "application/pdf",
      );
    const existingTargets = async (orgId: string) => {
      const ids = new Set((await expensesOf(orgId)).map((e) => e.id));
      for (const row of await rowsOf(orgId)) {
        if (row.matchedExpenseId) expect(ids).toContain(row.matchedExpenseId);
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
      const [e] = await db
        .select()
        .from(expenses)
        .where(eq(expenses.id, expenseId));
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
          expenseId: suggested.expenseId,
          inboundDocumentId: suggested.inboundDocumentId,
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
          suggested.expenseId!,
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
        suggested.expenseId!,
      );

      const merged = await resolveFlag(orgId, suggested.id, "same_document");

      expect(merged.kind).toBe("resolved");
      // The open card moved to the older expense with the record.
      expect(await overwrite()).toEqual({ kind: "resolved" });
      const left = await expensesOf(orgId);
      expect(left.map((e) => e.id)).toEqual([suggested.relatedExpenseId]);
    }, 30_000);

    it("RACE-27: a file attached next to Same document: no deadlock, the file ends on one expense (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        const suggested = await suggestion(orgId);
        const settled = await Promise.allSettled([
          attach(orgId, suggested.inboundDocumentId!),
          resolveFlag(orgId, suggested.id, "same_document"),
        ]);
        expectAllFulfilled(settled);
        const files = await db
          .select()
          .from(expenseAttachments)
          .where(
            eq(
              expenseAttachments.inboundDocumentId,
              suggested.inboundDocumentId!,
            ),
          );
        expect(files.length).toBeLessThanOrEqual(1);
        await existingTargets(orgId);
      }
    }, 120_000);

    it("RACE-28: a file attached next to the delete of its expense: no deadlock, no half link (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        asUser(orgId);
        const booked = await ingestSourceRecord(orgId, record());
        if (booked.kind !== "created") throw new Error("not booked");
        const settled = await Promise.allSettled([
          attach(orgId, booked.inboundDocumentId),
          deleteExpense(booked.expenseId),
        ]);
        expectAllFulfilled(settled);
        await existingTargets(orgId);
      }
    }, 120_000);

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

    it("RACE-30: Use myDATA values next to the delete of the expense: no deadlock (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        asUser(orgId);
        const { card } = await mismatchOnDraft(orgId);
        const overwrite = await prepareOverwrite(
          orgId,
          card.id,
          card.expenseId!,
        );
        const settled = await Promise.allSettled([
          overwrite(),
          deleteExpense(card.expenseId!),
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
          .insert(inboundDocuments)
          .values({
            orgId,
            countryCode: "GR",
            kind: "invoice",
            source: "mydata_received",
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
            expenseId: suggested.expenseId,
            inboundDocumentId: waiting.id,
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

    it("RACE-32: a file attached next to the delete of a draft invoice: no deadlock, no linked record without an invoice (20 rounds)", async () => {
      for (let i = 0; i < 20; i += 1) {
        const orgId = await newOrg();
        asUser(orgId);
        const typed = await typedInvoice(orgId, INVOICE_STATUS.DRAFT);
        const [row] = await db
          .insert(inboundDocuments)
          .values({
            orgId,
            countryCode: "GR",
            kind: "invoice",
            source: "mydata_transmitted",
            direction: "sale",
            externalRef: `RACE-${randomUUID()}`,
            amount: "124.00",
            currency: "EUR",
            issueDate: "2026-03-10",
            status: INBOUND_DOCUMENT_STATUS.MATCHED,
            matchedInvoiceId: typed.id,
          })
          .returning();
        const settled = await Promise.allSettled([
          attach(orgId, row.id),
          deleteInvoice(typed.id),
        ]);
        expectAllFulfilled(settled);
        const left = await invoicesOf(orgId);
        for (const r of await rowsOf(orgId)) {
          if (r.matchedInvoiceId) {
            expect(left.some((inv) => inv.id === r.matchedInvoiceId)).toBe(
              true,
            );
          }
        }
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
        expect([1, 2]).toContain((await expensesOf(orgId)).length);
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
          flag.expenseId!,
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
