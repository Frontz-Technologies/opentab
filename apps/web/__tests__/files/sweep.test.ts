import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  documentAttachments,
  files,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  NOT_INVOICE_REASON,
  inboxItems,
  jobOutbox,
} from "@opentab/db/schema";
import { createTestDb, type TestDatabase } from "@opentab/db/test-utils";
import type { Db } from "@opentab/db";
import { asApp, createDocument, createOrg } from "../books/writer-fixtures";
import { storedRecord } from "../helpers/bill-matching-fixtures";
import { seedFile } from "../helpers/documents-fixtures";
import { sweepOrgFiles } from "@/lib/files";

const DAY = 86_400_000;
const NOW = new Date("2026-06-30T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

let db: TestDatabase;
let teardown: () => Promise<void>;

beforeAll(async () => {
  ({ db, teardown } = await createTestDb());
});
afterAll(() => teardown());

const sweep = (org: string) =>
  sweepOrgFiles(<T>(fn: (tx: Db) => Promise<T>) => asApp(db, org, fn), org, {
    now: NOW,
  });

const newFile = (org: string, over: Parameters<typeof seedFile>[2] = {}) =>
  seedFile(db, org, {
    sha256: randomUUID().replaceAll("-", "").repeat(2),
    storageKey: `${org}/files/${randomUUID()}.pdf`,
    lastUsedAt: daysAgo(60),
    ...over,
  });

const setAside = (
  org: string,
  fileId: string,
  over: Parameters<typeof storedRecord>[2] = {},
) =>
  storedRecord(db, org, {
    source: INBOX_ITEM_SOURCE.MAILBOX,
    status: INBOX_ITEM_STATUS.IGNORED,
    ignoreReason: NOT_INVOICE_REASON,
    amount: null,
    fileId,
    updatedAt: daysAgo(31),
    ...over,
  });

const attach = async (org: string, fileId: string) => {
  const documentId = await createDocument(db, org, "bill");
  await db
    .insert(documentAttachments)
    .values({ orgId: org, documentId, fileId, provenance: "manual" });
};

const rowOf = async (id: string) =>
  (await db.select().from(files).where(eq(files.id, id)))[0];

const queuedOf = (org: string) =>
  db.select().from(jobOutbox).where(eq(jobOutbox.orgId, org));

const queuedKeys = async (org: string) =>
  (await queuedOf(org)).flatMap(
    (r) => (r.payload as { filePaths: string[] }).filePaths,
  );

describe("files nothing uses", () => {
  it("removes the row and queues its key for a day later", async () => {
    const org = await createOrg(db);
    const file = await newFile(org);

    expect(await sweep(org)).toEqual({ removed: 1, expired: 0 });

    expect(await rowOf(file.id)).toBeUndefined();
    const [job] = await queuedOf(org);
    expect(job.queue).toBe("delete-stored-files");
    expect(job.payload).toEqual({
      orgId: org,
      ownerId: file.id,
      filePaths: [file.storageKey],
    });
    expect(job.nextAttemptAt).toEqual(new Date(NOW.getTime() + DAY));
  });

  it("removes a file only when the last of three users is gone", async () => {
    const org = await createOrg(db);
    const file = await newFile(org);
    await attach(org, file.id);
    await attach(org, file.id);
    const item = await setAside(org, file.id, {
      status: INBOX_ITEM_STATUS.UNMATCHED,
      ignoreReason: null,
    });

    const [first, second] = await db
      .select()
      .from(documentAttachments)
      .where(eq(documentAttachments.fileId, file.id));
    for (const gone of [first, second]) {
      await sweep(org);
      expect(await rowOf(file.id)).toBeDefined();
      await db
        .delete(documentAttachments)
        .where(eq(documentAttachments.id, gone.id));
    }
    await sweep(org);
    expect(await rowOf(file.id)).toBeDefined();
    await db.delete(inboxItems).where(eq(inboxItems.id, item.id));

    await sweep(org);
    expect(await rowOf(file.id)).toBeUndefined();
  });

  it("keeps an unused file for 14 days, also one without bytes", async () => {
    const org = await createOrg(db);
    const young = await newFile(org, { lastUsedAt: daysAgo(13) });
    const unconfirmed = await newFile(org, {
      lastUsedAt: daysAgo(15),
      storedAt: null,
    });

    await sweep(org);

    expect(await rowOf(young.id)).toBeDefined();
    expect(await rowOf(unconfirmed.id)).toBeUndefined();
  });

  it("leaves the files of another organisation alone", async () => {
    const [org, other] = [await createOrg(db), await createOrg(db)];
    const theirs = await newFile(other);
    const theirMail = await newFile(other);
    await setAside(other, theirMail.id);

    expect(await sweep(org)).toEqual({ removed: 0, expired: 0 });

    expect(await rowOf(theirs.id)).toEqual(theirs);
    expect(await rowOf(theirMail.id)).toEqual(theirMail);
    expect(await queuedOf(other)).toEqual([]);
  });
});

describe("a run", () => {
  it("takes the oldest files up to its limit and leaves the rest to the next", async () => {
    const org = await createOrg(db);
    const [oldest, older, old] = [
      await newFile(org, { lastUsedAt: daysAgo(60) }),
      await newFile(org, { lastUsedAt: daysAgo(50) }),
      await newFile(org, { lastUsedAt: daysAgo(40) }),
    ];
    const run = () =>
      sweepOrgFiles(
        <T>(fn: (tx: Db) => Promise<T>) => asApp(db, org, fn),
        org,
        { now: NOW, limit: 2 },
      );

    expect(await run()).toEqual({ removed: 2, expired: 0 });
    expect(await rowOf(oldest.id)).toBeUndefined();
    expect(await rowOf(older.id)).toBeUndefined();
    expect(await rowOf(old.id)).toBeDefined();

    expect(await run()).toEqual({ removed: 1, expired: 0 });
  });
});

describe("mail that is no invoice", () => {
  it("loses its bytes after 30 days and keeps its row under a new key", async () => {
    const org = await createOrg(db);
    const file = await newFile(org);
    const item = await setAside(org, file.id);

    expect(await sweep(org)).toEqual({ removed: 0, expired: 1 });

    const after = await rowOf(file.id);
    expect(after.storedAt).toBeNull();
    expect(after.storageKey).not.toBe(file.storageKey);
    expect(after.storageKey).toMatch(
      new RegExp(`^${org}/files/[0-9a-f-]{36}\\.pdf$`),
    );
    expect(await queuedKeys(org)).toEqual([file.storageKey]);
    const [kept] = await db
      .select()
      .from(inboxItems)
      .where(eq(inboxItems.id, item.id));
    expect(kept.fileId).toBe(file.id);

    // The next day there is nothing left to do.
    expect(await sweep(org)).toEqual({ removed: 0, expired: 0 });
  });

  it.each([
    ["a verdict of 29 days ago", { updatedAt: daysAgo(29) }],
    ["an item ignored for another reason", { ignoreReason: "by_user" }],
    ["an ignored item without a reason", { ignoreReason: null }],
    [
      "an item waiting to be read",
      { status: INBOX_ITEM_STATUS.UNMATCHED, ignoreReason: null },
    ],
  ])("keeps the bytes of %s", async (_, over) => {
    const org = await createOrg(db);
    const file = await newFile(org);
    await setAside(org, file.id, over);

    await sweep(org);

    expect(await rowOf(file.id)).toEqual(file);
  });

  it("keeps the bytes while any item, document or recent upload needs them", async () => {
    const org = await createOrg(db);
    const shared = await newFile(org);
    await setAside(org, shared.id);
    await setAside(org, shared.id, {
      status: INBOX_ITEM_STATUS.UNMATCHED,
      ignoreReason: null,
    });
    const attached = await newFile(org);
    await setAside(org, attached.id);
    await attach(org, attached.id);
    const uploadedAgain = await newFile(org, { lastUsedAt: daysAgo(1) });
    await setAside(org, uploadedAgain.id);

    expect(await sweep(org)).toEqual({ removed: 0, expired: 0 });
  });
});
