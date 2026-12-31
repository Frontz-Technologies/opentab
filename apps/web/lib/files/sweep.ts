import { randomUUID } from "node:crypto";
import { extname } from "node:path/posix";
import {
  and,
  eq,
  exists,
  isNotNull,
  lt,
  notExists,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  documentAttachments,
  files,
  inboxItems,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
  NOT_INVOICE_REASON,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { enqueueInTx, QUEUE } from "@/lib/jobs";
import type { FileScope } from "./upload";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Days a file is kept after its last upload or removal from a document. Longer
 * than the 7 days a proposal that names a file can still be approved.
 */
const UNUSED_KEEP_DAYS = 14;
/** Days a mailed file that is no invoice keeps its bytes after that verdict. */
const NOT_INVOICE_KEEP_DAYS = 30;
/** Days an object outlives its row, for a backup or package that has listed it. */
const OBJECT_KEEP_DAYS = 1;
/** Files of each rule per organisation and run; the next run does the rest. */
const MAX_FILES_PER_RUN = 500;

/** Which files a rule takes. Asked of the list, and again under the lock. */
type Condition = (db: Db, now: Date) => SQL | undefined;

const daysBefore = (now: Date, days: number) =>
  new Date(now.getTime() - days * DAY_MS);

const attachmentOfFile = (db: Db) =>
  db
    .select({ one: sql`1` })
    .from(documentAttachments)
    .where(
      and(
        eq(documentAttachments.orgId, files.orgId),
        eq(documentAttachments.fileId, files.id),
      ),
    );

const itemOfFile = (db: Db, which?: SQL) =>
  db
    .select({ one: sql`1` })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.orgId, files.orgId),
        eq(inboxItems.fileId, files.id),
        which,
      ),
    );

const unused: Condition = (db, now) =>
  and(
    lt(files.lastUsedAt, daysBefore(now, UNUSED_KEEP_DAYS)),
    notExists(attachmentOfFile(db)),
    notExists(itemOfFile(db)),
  );

/** Every item of the file is an old enough "no invoice" verdict on a mail. */
const expiredMail: Condition = (db, now) => {
  const oldVerdict = and(
    eq(inboxItems.source, INBOX_ITEM_SOURCE.MAILBOX),
    eq(inboxItems.status, INBOX_ITEM_STATUS.IGNORED),
    eq(inboxItems.ignoreReason, NOT_INVOICE_REASON),
    lt(inboxItems.updatedAt, daysBefore(now, NOT_INVOICE_KEEP_DAYS)),
  );
  return and(
    isNotNull(files.storedAt),
    lt(files.lastUsedAt, daysBefore(now, UNUSED_KEEP_DAYS)),
    notExists(attachmentOfFile(db)),
    exists(itemOfFile(db, oldVerdict)),
    // `is not true`: an item without a reason is no verdict either.
    notExists(itemOfFile(db, sql`(${oldVerdict}) is not true`)),
  );
};

const ofOrg = (orgId: string, id: string) =>
  and(eq(files.orgId, orgId), eq(files.id, id));

/**
 * Locks the row, or says that someone else holds it: an upload, or a writer
 * that points at the file (its foreign key locks the row). The conditions are
 * asked in a later statement, which sees what was committed before the lock.
 */
async function lockFile(db: Db, orgId: string, id: string): Promise<boolean> {
  const rows = await db
    .select({ id: files.id })
    .from(files)
    .where(ofOrg(orgId, id))
    .for("update", { skipLocked: true });
  return rows.length === 1;
}

/** The object is deleted by a job, later: no storage call in a transaction. */
async function queueObjectDelete(
  db: Db,
  orgId: string,
  fileId: string,
  key: string,
  now: Date,
): Promise<void> {
  await enqueueInTx(
    db,
    orgId,
    QUEUE.DELETE_STORED_FILES,
    { orgId, ownerId: fileId, filePaths: [key] },
    { notBefore: new Date(now.getTime() + OBJECT_KEEP_DAYS * DAY_MS) },
  );
}

/** Removes the row of a file nothing uses. False when it is kept. */
async function removeUnused(
  db: Db,
  orgId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  if (!(await lockFile(db, orgId, id))) return false;
  const [gone] = await db
    .delete(files)
    .where(and(ofOrg(orgId, id), unused(db, now)))
    .returning({ storageKey: files.storageKey });
  if (!gone) return false;
  await queueObjectDelete(db, orgId, id, gone.storageKey, now);
  return true;
}

/**
 * Gives up the bytes of a mailed file that is no invoice. The row stays: the
 * item points at it and its hash stops a second import. It gets a new key, so
 * that a later upload is not hit by the delete of the old one.
 */
async function expireMail(
  db: Db,
  orgId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  if (!(await lockFile(db, orgId, id))) return false;
  // The items too: whoever takes one (a bill made from it) must wait or win.
  const ofFile = and(eq(inboxItems.orgId, orgId), eq(inboxItems.fileId, id));
  const locked = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(ofFile)
    .for("update", { skipLocked: true });
  const all = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(ofFile);
  if (locked.length < all.length) return false;
  const [file] = await db
    .select({ storageKey: files.storageKey })
    .from(files)
    .where(and(ofOrg(orgId, id), expiredMail(db, now)));
  if (!file) return false;
  await db
    .update(files)
    .set({
      storedAt: null,
      storageKey: `${orgId}/files/${randomUUID()}${extname(file.storageKey)}`,
    })
    .where(ofOrg(orgId, id));
  await queueObjectDelete(db, orgId, id, file.storageKey, now);
  return true;
}

/** One transaction for each listed file, so one lock is held at a time. */
async function sweep(
  inOrg: FileScope,
  orgId: string,
  now: Date,
  limit: number,
  condition: Condition,
  remove: typeof removeUnused,
): Promise<number> {
  const listed = await inOrg((db) =>
    db
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.orgId, orgId), condition(db, now)))
      .orderBy(files.lastUsedAt)
      .limit(limit),
  );
  let done = 0;
  for (const { id } of listed) {
    if (await inOrg((db) => remove(db, orgId, id, now))) done++;
  }
  return done;
}

/**
 * Removes the files of an organisation that nothing uses any more, and the
 * bytes of mailed files that are no invoice. A file that is in use right now is
 * left for the next run.
 */
export async function sweepOrgFiles(
  inOrg: FileScope,
  orgId: string,
  { now = new Date(), limit = MAX_FILES_PER_RUN } = {},
): Promise<{ removed: number; expired: number }> {
  const removed = await sweep(inOrg, orgId, now, limit, unused, removeUnused);
  const expired = await sweep(
    inOrg,
    orgId,
    now,
    limit,
    expiredMail,
    expireMail,
  );
  return { removed, expired };
}
