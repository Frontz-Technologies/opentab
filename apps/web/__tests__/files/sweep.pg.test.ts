/**
 * The file sweep beside a writer, on a real PostgreSQL (PGlite has one
 * connection). One side holds its transaction open, so the order is stated and
 * not left to timing. Runs only with TENANCY_PG=1 (see documents-bill-race.pg).
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import {
  documentAttachments,
  documents,
  files,
  inboxItems,
  jobOutbox,
  organisations,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  NOT_INVOICE_REASON,
} from "@opentab/db/schema";
import type { TestDatabase } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { asApp, createDocument } from "../books/writer-fixtures";
import { storedRecord } from "../helpers/bill-matching-fixtures";
import { seedFile } from "../helpers/documents-fixtures";
import { backendPid, waitUntilBlockedBy } from "../helpers/pg-wait";

const enabled = process.env.TENANCY_PG === "1";

it.runIf(!enabled && !!process.env.CI)("runs with TENANCY_PG=1 in CI", () => {
  expect.unreachable("TENANCY_PG=1 is required in CI");
});

vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));

import { db as appDb } from "@/lib/db";
import { attachFile } from "@/lib/books";
import { claimFile, sweepOrgFiles } from "@/lib/files";
import { linkInboxItemToBill, saveBillForInboxItem } from "@/lib/inbox";

const db = appDb as unknown as TestDatabase;
const orgs: string[] = [];
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

async function newOrg(): Promise<string> {
  const slug = `file-sweep-${randomUUID()}`;
  const [org] = await db
    .insert(organisations)
    .values({
      name: slug,
      slug,
      timeZone: "Europe/Athens",
      countryCode: "GR",
      defaultCurrency: "EUR",
    })
    .returning({ id: organisations.id });
  orgs.push(org.id);
  return org.id;
}

/** A file that nothing has used for two months. */
const oldFile = (org: string) =>
  seedFile(db, org, {
    sha256: randomUUID().replaceAll("-", "").repeat(2),
    storageKey: `${org}/files/${randomUUID()}.pdf`,
    lastUsedAt: daysAgo(60),
  });

/** An old file of a mail judged no invoice a month ago, with its item. */
async function setAsideMail(org: string) {
  const file = await oldFile(org);
  const item = await storedRecord(db, org, {
    source: INBOX_ITEM_SOURCE.MAILBOX,
    status: INBOX_ITEM_STATUS.IGNORED,
    ignoreReason: NOT_INVOICE_REASON,
    amount: null,
    fileId: file.id,
    updatedAt: daysAgo(31),
  });
  return { file, item };
}

const scopeOf =
  (org: string) =>
  <T>(fn: (tx: Db) => Promise<T>) =>
    asApp(db, org, fn);

/** Runs `work` in a transaction that stays open until `commit` is called. */
async function held<T>(org: string, work: (tx: Db) => Promise<T>) {
  const gate = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<number>();
  const done = asApp(db, org, async (tx) => {
    const result = await work(tx);
    ready.resolve(await backendPid(tx as unknown as TestDatabase));
    await gate.promise;
    return result;
  });
  const pid = await Promise.race([
    ready.promise,
    done.then(() => Promise.reject(new Error("ended without holding"))),
  ]);
  return {
    pid,
    commit: () => {
      gate.resolve();
      return done;
    },
  };
}

/**
 * The sweep, stopped inside the transaction that took the file, which is the
 * first one that has queued a delete, before it commits.
 */
async function heldSweep(org: string) {
  const gate = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<number>();
  const done = sweepOrgFiles(
    <T>(fn: (tx: Db) => Promise<T>) =>
      asApp(db, org, async (tx) => {
        const result = await fn(tx);
        const queued = await tx
          .select({ id: jobOutbox.id })
          .from(jobOutbox)
          .where(eq(jobOutbox.orgId, org));
        if (queued.length > 0) {
          ready.resolve(await backendPid(tx as unknown as TestDatabase));
          await gate.promise;
        }
        return result;
      }),
    org,
  );
  const pid = await ready.promise;
  return {
    pid,
    commit: () => {
      gate.resolve();
      return done;
    },
  };
}

const rowOf = async (id: string) =>
  (await db.select().from(files).where(eq(files.id, id)))[0];
const queuedOf = (org: string) =>
  db.select().from(jobOutbox).where(eq(jobOutbox.orgId, org));
const itemOf = async (id: string) =>
  (await db.select().from(inboxItems).where(eq(inboxItems.id, id)))[0];

const claim = (org: string, file: typeof files.$inferSelect) => (tx: Db) =>
  claimFile(tx, org, {
    sha256: file.sha256,
    size: file.size,
    mime: file.mimeType,
    ext: "pdf",
    name: file.originalName,
  });

const typedBill = (org: string) => ({
  attemptId: "a1",
  total: "99.00",
  document: {
    orgId: org,
    kind: "bill" as const,
    origin: "mailbox" as const,
    counterpartyName: "Typed supplier",
    issueDate: "2026-03-10",
    currencyCode: "EUR" as const,
    content: {
      mode: "computed" as const,
      lines: [{ name: "Item", quantity: "1", unitPrice: "99.00", taxes: [] }],
    },
  },
});

describe.skipIf(!enabled)("the file sweep beside a writer", () => {
  afterAll(async () => {
    if (orgs.length === 0) return;
    await db
      .delete(documentAttachments)
      .where(inArray(documentAttachments.orgId, orgs));
    await db.delete(inboxItems).where(inArray(inboxItems.orgId, orgs));
    await db.delete(files).where(inArray(files.orgId, orgs));
    await db.delete(documents).where(inArray(documents.orgId, orgs));
    await db.delete(organisations).where(inArray(organisations.id, orgs));
  });

  it("skips a file an upload is claiming, and keeps it afterwards", async () => {
    const org = await newOrg();
    const file = await oldFile(org);
    const upload = await held(org, claim(org, file));

    expect(await sweepOrgFiles(scopeOf(org), org)).toEqual({
      removed: 0,
      expired: 0,
    });

    await upload.commit();
    await sweepOrgFiles(scopeOf(org), org);
    expect(await rowOf(file.id)).toBeDefined();
    expect(await queuedOf(org)).toEqual([]);
  });

  it("gives an upload that meets the removal a new row and a new key", async () => {
    const org = await newOrg();
    const file = await oldFile(org);
    const removal = await heldSweep(org);
    // Nothing is queued, and no object deleted, before the removal commits.
    expect(await queuedOf(org)).toEqual([]);

    const upload = asApp(db, org, claim(org, file));
    await waitUntilBlockedBy(db, removal.pid);
    await removal.commit();

    const claimed = await upload;
    expect(claimed.id).not.toBe(file.id);
    expect(claimed.storageKey).not.toBe(file.storageKey);
    expect(await queuedOf(org)).toHaveLength(1);
  });

  it("skips a file that is being attached", async () => {
    const org = await newOrg();
    const file = await oldFile(org);
    const documentId = await createDocument(db, org, "bill");
    const attach = await held(org, (tx) =>
      attachFile(tx, {
        orgId: org,
        documentId,
        fileId: file.id,
        provenance: "manual",
      }),
    );

    expect((await sweepOrgFiles(scopeOf(org), org)).removed).toBe(0);

    await attach.commit();
    await sweepOrgFiles(scopeOf(org), org);
    expect(await rowOf(file.id)).toBeDefined();
  });

  it("refuses an attach that meets the removal", async () => {
    const org = await newOrg();
    const file = await oldFile(org);
    const documentId = await createDocument(db, org, "bill");
    const removal = await heldSweep(org);

    const attached = asApp(db, org, (tx) =>
      attachFile(tx, {
        orgId: org,
        documentId,
        fileId: file.id,
        provenance: "manual",
      }),
    ).catch((e: unknown) => e);
    await waitUntilBlockedBy(db, removal.pid);
    await removal.commit();

    expect(await attached).toHaveProperty(
      "message",
      expect.stringContaining("no longer stored"),
    );
    expect(await rowOf(file.id)).toBeUndefined();
  });

  it.each([
    [
      "a new bill",
      (tx: Db, org: string, itemId: string) =>
        saveBillForInboxItem(tx, org, itemId, typedBill(org)),
    ],
    [
      "the file added to a bill",
      async (tx: Db, org: string, itemId: string) => {
        const billId = await createDocument(db, org, "bill");
        return linkInboxItemToBill(tx, org, itemId, billId);
      },
    ],
  ])("answers file_gone for %s that meets the 30-day rule", async (_, act) => {
    const org = await newOrg();
    const { file, item } = await setAsideMail(org);
    const removal = await heldSweep(org);

    const saved = asApp(db, org, (tx) => act(tx, org, item.id));
    await waitUntilBlockedBy(db, removal.pid);
    await removal.commit();

    expect(await saved).toEqual({ kind: "file_gone" });
    expect((await rowOf(file.id)).storedAt).toBeNull();
    expect((await itemOf(item.id)).documentId).toBeNull();
  });

  it("leaves the mail whose item alone is held", async () => {
    const org = await newOrg();
    const { file, item } = await setAsideMail(org);
    const holder = await held(org, (tx) =>
      tx
        .select({ id: inboxItems.id })
        .from(inboxItems)
        .where(eq(inboxItems.id, item.id))
        .for("update"),
    );

    expect((await sweepOrgFiles(scopeOf(org), org)).expired).toBe(0);

    await holder.commit();
    expect((await rowOf(file.id)).storedAt).not.toBeNull();
    expect(await queuedOf(org)).toEqual([]);
  });

  it("leaves the mail of a bill that is being made", async () => {
    const org = await newOrg();
    const { file, item } = await setAsideMail(org);
    const save = await held(org, (tx) =>
      saveBillForInboxItem(tx, org, item.id, typedBill(org)),
    );

    expect((await sweepOrgFiles(scopeOf(org), org)).expired).toBe(0);

    expect(await save.commit()).toMatchObject({ kind: "saved" });
    await sweepOrgFiles(scopeOf(org), org);
    expect((await rowOf(file.id)).storedAt).not.toBeNull();
    expect(await queuedOf(org)).toEqual([]);
  });
});
