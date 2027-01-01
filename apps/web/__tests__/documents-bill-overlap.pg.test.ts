/**
 * A call that meets a bill changed meanwhile, on a real PostgreSQL. One
 * transaction holds the bill's lock and changes it; the call under test starts
 * while it is held, must be seen waiting in pg_locks, and then sees the
 * committed state. Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  contacts,
  documentAttachments,
  documents,
  files,
  inboxItems,
  organisations,
  paymentAllocations,
  payments,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { TestDatabase } from "@opentab/db/test-utils";
import { lockDocuments, recordPayment } from "@/lib/books";
import { asApp, createDocument } from "./books/writer-fixtures";
import { ARRIVING, storedRecord } from "./helpers/bill-matching-fixtures";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  throw new Error("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

import { db as appDb } from "@/lib/db";
import { applyReconciled } from "./helpers/apply-reconciled";
import { claimAndFill } from "@/lib/inbox/claim";
import { linkDocumentToBill } from "@/lib/inbox/link";
import { seedFile } from "./helpers/documents-fixtures";
import { testOrg } from "@opentab/db/test-utils";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];

async function newOrg(): Promise<string> {
  const slug = `bill-overlap-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}
const newBill = (org: string) =>
  createDocument(db, org, "bill", {
    counterpartyTaxId: "123456789",
    number: "INV-77",
    issueDate: "2026-03-10",
  });

/**
 * Holds the bill's lock in one transaction, runs `change` in it, starts
 * `call`, checks that it is still waiting, then commits. Returns the call's
 * result and what the pause showed.
 */
async function overlap<T>(
  org: string,
  billId: string,
  change: (tx: Db) => Promise<void>,
  call: () => Promise<T>,
): Promise<{ result: T; waited: boolean }> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let holderPid = 0;
  let locked!: () => void;
  const ready = new Promise<void>((r) => (locked = r));
  const holder = asApp(db, org, async (tx) => {
    holderPid = await backendPid(tx as unknown as TestDatabase);
    await lockDocuments(tx, org, [billId]);
    await change(tx);
    locked();
    await gate;
  });
  await ready;
  let settled = false;
  const running = call();
  running.then(
    () => (settled = true),
    () => (settled = true),
  );
  // Blocked behind the lock the holder keeps: read from pg_locks, not a pause.
  await waitUntilBlockedBy(db, holderPid);
  const waited = !settled;
  release();
  await holder;
  return { result: await running, waited };
}

const fill = (org: string, id: string) =>
  applyReconciled(
    db as never,
    org,
    {
      entity: "expense",
      identity: ARRIVING,
      insert: async () => ({ failed: "lost" as const }),
    },
    {
      idempotencyKey: `k-${randomUUID()}`,
      resolve: { kind: "link", target: { type: "expense", id } },
      fill: {},
    },
  );
const paymentsOf = (org: string) =>
  db.select().from(payments).where(eq(payments.orgId, org));
const paidOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0].paidTotal;
const full = (org: string, id: string) => ({
  orgId: org,
  direction: "out" as const,
  paidOn: "2026-03-11",
  amount: "100.00",
  currencyCode: "EUR",
  exchangeRate: "1",
  allocations: [{ documentId: id, amount: "100.00" }],
});

describe.skipIf(!enabled)("a bill changed while a call meets it", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    const ids = (
      await db
        .select({ id: payments.id })
        .from(payments)
        .where(inArray(payments.orgId, orgs))
    ).map((p) => p.id);
    if (ids.length > 0) {
      await db
        .delete(paymentAllocations)
        .where(inArray(paymentAllocations.paymentId, ids));
    }
    await db.delete(payments).where(inArray(payments.orgId, orgs));
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, orgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, orgs));
    await db.delete(files).where(inArray(files.orgId, orgs));
    await db.delete(documents).where(inArray(documents.orgId, orgs));
    await db.delete(contacts).where(inArray(contacts.orgId, orgs));
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("a bill voided during a link takes no record", async () => {
    const org = await newOrg();
    const id = await newBill(org);
    const row = await storedRecord(db, org);
    const { result, waited } = await overlap(
      org,
      id,
      async (tx) => {
        await tx
          .update(documents)
          .set({ status: "void", voidedAt: new Date() })
          .where(eq(documents.id, id));
      },
      () =>
        asApp(db, org, (tx) =>
          linkDocumentToBill(tx, org, row, id, "vat_number_amount"),
        ),
    );
    expect(waited).toBe(true);
    expect(result).toBe(false);
    const [after] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, row.id));
    expect(after.documentId).toBeNull();
  });

  it("a bill edited during a claim is compared with its new amount", async () => {
    const org = await newOrg();
    const id = await newBill(org);
    const row = await storedRecord(db, org);
    const { result, waited } = await overlap(
      org,
      id,
      async (tx) => {
        await tx
          .update(documents)
          .set({
            lineNetTotal: "105.00",
            taxExclusiveTotal: "105.00",
            taxInclusiveTotal: "105.00",
            payableTotal: "105.00",
          })
          .where(eq(documents.id, id));
      },
      () =>
        asApp(db, org, (tx) =>
          claimAndFill(tx, org, row, id, "vat_number_amount"),
        ),
    );
    expect(waited).toBe(true);
    expect(result).toBe("amount_differs");
  });

  it("a bill paid during a fill is not paid twice", async () => {
    const org = await newOrg();
    const id = await newBill(org);
    const { result, waited } = await overlap(
      org,
      id,
      (tx) => recordPayment(tx, full(org, id)).then(() => undefined),
      () => fill(org, id),
    );
    expect(waited).toBe(true);
    expect(result.kind).toBe("linked");
    expect(await paymentsOf(org)).toHaveLength(1);
    expect(await paidOf(id)).toBe("100.00");
  });

  it("two fills at once link both and pay nothing (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const id = await newBill(org);
      const results = await Promise.all([fill(org, id), fill(org, id)]);
      expect(results.every((r) => r.kind === "linked")).toBe(true);
      // A fill carries no proof of payment.
      expect(await paymentsOf(org)).toEqual([]);
      expect(await paidOf(id)).toBe("0.00");
    }
  });

  it("a mail record and a tax record of one bill link together, each file stored once", async () => {
    const org = await newOrg();
    const id = await newBill(org);
    const mail = await storedRecord(db, org, {
      fileId: (
        await seedFile(db, org, {
          sha256: "d".repeat(64),
          storageKey: `o/${org}/mail`,
        })
      ).id,
    });
    const tax = await storedRecord(db, org, {
      fileId: (
        await seedFile(db, org, {
          sha256: "e".repeat(64),
          storageKey: `o/${org}/tax`,
        })
      ).id,
    });
    const { result, waited } = await overlap(
      org,
      id,
      async () => undefined,
      () =>
        Promise.all(
          [mail, tax].map((row) =>
            asApp(db, org, (tx) =>
              linkDocumentToBill(tx, org, row, id, "vat_number_amount"),
            ),
          ),
        ),
    );
    expect(waited).toBe(true);
    expect(result).toEqual([true, true]);
    expect(
      await db
        .select()
        .from(documentAttachments)
        .where(eq(documentAttachments.orgId, org)),
    ).toHaveLength(2);
    expect(
      await db.select().from(files).where(eq(files.orgId, org)),
    ).toHaveLength(2);
  });
});
