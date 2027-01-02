/**
 * Card answers, merges and undo at once, on a real PostgreSQL (PGlite has one
 * connection). Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import {
  activities,
  contacts,
  documentAttachments,
  documentFlags,
  documents,
  files,
  inboxItems,
  organisations,
  paymentAllocations,
  payments,
  users,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import type { TestDatabase } from "@opentab/db/test-utils";
import {
  lockDocuments,
  recordAutomaticPayment,
  voidPayment,
} from "@/lib/books";
import { ACTIVITY_TYPE, ENTITY_TYPE } from "@/lib/entities";
import { asApp, createDocument } from "./books/writer-fixtures";
import { fill } from "./helpers/bill-engine-fixtures";
import { storedRecord } from "./helpers/bill-matching-fixtures";
import { backendPid, waitUntilBlockedBy } from "./helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

import { db as appDb } from "@/lib/db";
import { saveBillForInboxItem } from "@/lib/inbox/bill-inbox";
import { claimAndFill } from "@/lib/inbox/claim";
import { seedFile } from "./helpers/documents-fixtures";
import { testOrg } from "@opentab/db/test-utils";
import { resolveFlag } from "./helpers/inbox-writers";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];
const people: string[] = [];

async function newOrg(): Promise<string> {
  const slug = `bill-answers-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values(testOrg({ name: slug, slug, countryCode: "GR" }))
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}

/** A booked bill at no VAT, as a record states it. */
const newBill = (org: string, payable = "100.00") =>
  createDocument(db, org, "bill", {
    payable,
    counterpartyTaxId: "123456789",
    number: "INV-77",
    issueDate: "2026-03-10",
    amountsMode: "recorded",
  });

/** Two bills of one purchase with the card that asks about them. */
async function suggested(org: string) {
  const older = await newBill(org);
  const newer = await newBill(org);
  const [flag] = await db
    .insert(documentFlags)
    .values({
      orgId: org,
      kind: "suggested_match",
      documentId: newer,
      relatedDocumentId: older,
    })
    .returning();
  return { older, newer, flagId: flag.id };
}

const autoPay = (org: string, documentId: string) =>
  asApp(db, org, (tx) =>
    recordAutomaticPayment(tx, {
      orgId: org,
      documentId,
      paid: { origin: "record", today: new Date().toISOString().slice(0, 10) },
    }),
  );

const billOf = async (id: string) =>
  (await db.select().from(documents).where(eq(documents.id, id)))[0];

/**
 * Holds `lock` in one transaction, starts `call`, waits until it is blocked
 * behind it, then runs `change` in the same transaction and commits.
 */
async function overlap<T>(
  org: string,
  lock: (tx: Db) => Promise<unknown>,
  change: (tx: Db) => Promise<unknown>,
  call: () => Promise<T>,
): Promise<T> {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let holderPid = 0;
  let locked!: () => void;
  const ready = new Promise<void>((r) => (locked = r));
  const holder = asApp(db, org, async (tx) => {
    holderPid = await backendPid(tx as unknown as TestDatabase);
    await lock(tx);
    locked();
    await gate;
    await change(tx);
  });
  await ready;
  const running = call();
  running.catch(() => undefined);
  await waitUntilBlockedBy(db, holderPid);
  release();
  await holder;
  return running;
}

/** Resolves once a call waits for its turn behind the organisation's lock. */
const waitForQueuedTurn = (org: string) =>
  vi.waitFor(
    async () => {
      const rows = (await db.execute(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${"documents:" + org}::text, 0)`,
      )) as unknown as { n: number }[];
      expect(rows[0].n).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 20 },
  );

/**
 * Two calls of one organisation that surely meet: `first` holds its turn,
 * blocked on the row `lock` keeps, while `second` waits for that turn.
 */
async function queued<A, B>(
  org: string,
  lock: (tx: Db) => Promise<unknown>,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  let later!: Promise<B>;
  const earlier = await overlap(
    org,
    lock,
    async () => {
      later = second();
      later.catch(() => undefined);
      await waitForQueuedTurn(org);
    },
    first,
  );
  return [earlier, await later];
}

/** The first lock of an undo: the payment's own row. */
const lockPayment = (id: string) => (tx: Db) =>
  tx.select().from(payments).where(eq(payments.id, id)).for("update");

describe.skipIf(!enabled)("answers about bills at once", () => {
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
    await db.delete(activities).where(inArray(activities.orgId, orgs));
    await db.delete(documentFlags).where(inArray(documentFlags.orgId, orgs));
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, orgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, orgs));
    await db.delete(files).where(inArray(files.orgId, orgs));
    await db.delete(documents).where(inArray(documents.orgId, orgs));
    await db.delete(contacts).where(inArray(contacts.orgId, orgs));
    await db.delete(organisations).where(inArray(organisations.id, orgs));
    if (people.length > 0) {
      await db.delete(users).where(inArray(users.id, people));
    }
  });

  it("merges two bills once when asked twice (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const { older, newer, flagId } = await suggested(org);
      const results = await queued(
        org,
        (tx) => lockDocuments(tx, org, [older]),
        () => resolveFlag(org, flagId, "same_document"),
        () => resolveFlag(org, flagId, "same_document"),
      );
      expect(results).toEqual([
        { kind: "resolved" },
        { kind: "unsupported", reason: "already_settled" },
      ]);
      expect((await billOf(older)).status).toBe("booked");
      expect((await billOf(newer)).status).toBe("void");
    }
  });

  it("an undo during a merge leaves the bill that stays unpaid", async () => {
    const org = await newOrg();
    const { older, newer, flagId } = await suggested(org);
    const paid = await autoPay(org, newer);
    const result = await overlap(
      org,
      lockPayment(paid!.paymentId),
      (tx) => voidPayment(tx, { orgId: org, paymentId: paid!.paymentId }),
      () => resolveFlag(org, flagId, "same_document"),
    );
    expect(result).toEqual({ kind: "resolved" });
    expect((await billOf(older)).paidTotal).toBe("0.00");
  });

  it("an undo during a VAT fill waits, and neither fails", async () => {
    const org = await newOrg();
    const id = await newBill(org, "124.00");
    const paid = await autoPay(org, id);
    const row = await storedRecord(db, org, {
      amount: "124.00",
      bookedVat: "24.00",
    });
    const result = await overlap(
      org,
      lockPayment(paid!.paymentId),
      (tx) => voidPayment(tx, { orgId: org, paymentId: paid!.paymentId }),
      () =>
        asApp(db, org, (tx) =>
          claimAndFill(tx, org, row, id, "vat_number_amount", {
            afterLink: fill,
          }),
        ),
    );
    expect(result).toBe("linked");
    expect(await billOf(id)).toMatchObject({
      vatTotal: "24.00",
      paidTotal: "0.00",
    });
  });

  it("sees an edit saved while the merge waited", async () => {
    const org = await newOrg();
    const { newer, flagId } = await suggested(org);
    const userId = `u-${org}`;
    people.push(userId);
    await db
      .insert(users)
      .values({ id: userId, name: "Person", email: `${org}@example.com` });
    const result = await overlap(
      org,
      (tx) => lockDocuments(tx, org, [newer]),
      (tx) =>
        tx.insert(activities).values({
          orgId: org,
          entityType: ENTITY_TYPE.DOCUMENT,
          entityId: newer,
          userId,
          type: ACTIVITY_TYPE.DOCUMENT_UPDATED,
          payload: { lines: true },
        }),
      () => resolveFlag(org, flagId, "same_document"),
    );
    expect(result).toEqual({ kind: "unsupported", reason: "draft_edited" });
    expect((await billOf(newer)).status).toBe("booked");
  });

  it("an inbox form and a card answer link one item once (10 rounds)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const org = await newOrg();
      const billId = await newBill(org);
      const row = await storedRecord(db, org, {
        source: "mailbox",
        fileId: (
          await seedFile(db, org, {
            sha256: randomUUID().replaceAll("-", "").padEnd(64, "0"),
          })
        ).id,
      });
      const [flag] = await db
        .insert(documentFlags)
        .values({
          orgId: org,
          kind: "possible_duplicate",
          documentId: billId,
          inboxItemId: row.id,
          detailJson: { reason: "duplicate" },
        })
        .returning();

      const save = () =>
        saveBillForInboxItem(appDb, org, row.id, {
          attemptId: randomUUID(),
          total: "100.00",
          isNew: true,
          document: {
            orgId: org,
            kind: "bill",
            origin: "mailbox",
            counterpartyName: "Other",
            issueDate: "2026-03-10",
            currencyCode: "EUR",
            content: {
              mode: "computed",
              lines: [
                {
                  name: "Work",
                  quantity: "1",
                  unitPrice: "100.00",
                  taxes: [{ taxType: "vat", categoryCode: "Z", rate: "0" }],
                },
              ],
            },
          },
        });
      const answer = () => resolveFlag(org, flag.id, "duplicate");
      const holdItem = (tx: Db) =>
        tx
          .select()
          .from(inboxItems)
          .where(eq(inboxItems.id, row.id))
          .for("update");
      // Each takes the first turn in half of the rounds.
      const saved =
        i % 2 === 0
          ? (await queued(org, holdItem, save, answer))[0]
          : (await queued(org, holdItem, answer, save))[1];

      const bills = await db
        .select()
        .from(documents)
        .where(eq(documents.orgId, org));
      const [after] = await db
        .select()
        .from(inboxItems)
        .where(eq(inboxItems.id, row.id));
      // Whoever came first, the item is on the bill its answer named.
      expect(saved.kind === "saved" || saved.kind === "booked").toBe(true);
      expect(after.documentId).toBe("id" in saved ? saved.id : null);
      expect(bills).toHaveLength(saved.kind === "saved" ? 2 : 1);
    }
  });
});
