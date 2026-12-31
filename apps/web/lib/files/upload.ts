import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { files } from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { FileGoneError } from "@/lib/books";
import { putObject } from "@/lib/storage";

/** One transaction of the organisation; storage is never called inside it. */
export type FileScope = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

/** What a file is, known before its bytes are stored. */
export interface FileFacts {
  sha256: string;
  size: number;
  mime: string;
  /** Extension of the storage key, without the dot. */
  ext: string;
  name: string;
}

/** A file as it comes in: the bytes and what the caller knows about them. */
export type NewUpload = Pick<FileFacts, "mime" | "ext" | "name"> & {
  bytes: Buffer;
};

export function factsOf({ bytes, ...rest }: NewUpload): FileFacts {
  return {
    ...rest,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
}

/**
 * Step 1 of an upload, to be committed before a byte moves: the one row of
 * these bytes in the organisation. A new row has its id in its key, so a key is
 * never used twice. A row that is there keeps its key and name.
 */
export async function claimFile(db: Db, orgId: string, facts: FileFacts) {
  const id = randomUUID();
  const [row] = await db
    .insert(files)
    .values({
      id,
      orgId,
      storageKey: `${orgId}/files/${id}.${facts.ext}`,
      sha256: facts.sha256,
      mimeType: facts.mime,
      size: facts.size,
      // Only the base name: the client path is not stored.
      originalName: (facts.name.split(/[\\/]/).pop() || "file").slice(0, 255),
    })
    .onConflictDoUpdate({
      target: [files.orgId, files.sha256],
      set: { lastUsedAt: sql`now()` },
    })
    .returning({ id: files.id, storageKey: files.storageKey });
  return row;
}

/**
 * Step 2, outside any transaction, also for bytes the row already had: the same
 * key gets the same bytes, which repairs a lost object.
 */
export async function putClaimedFile(
  storageKey: string,
  bytes: Buffer,
): Promise<void> {
  await putObject(storageKey, bytes);
}

/** Step 3: the bytes are in storage. Refused when the row or its key is gone. */
export async function confirmFile(
  db: Db,
  orgId: string,
  { fileId, storageKey }: { fileId: string; storageKey: string },
): Promise<void> {
  const [row] = await db
    .update(files)
    .set({ storedAt: sql`now()` })
    .where(
      and(
        eq(files.orgId, orgId),
        eq(files.id, fileId),
        eq(files.storageKey, storageKey),
      ),
    )
    .returning({ id: files.id });
  if (!row) throw new FileGoneError();
}

/** The three steps in one call, for a caller that holds the bytes. */
export async function uploadFile(
  scope: FileScope,
  orgId: string,
  upload: NewUpload,
): Promise<{ id: string; storageKey: string }> {
  const claimed = await scope((db) => claimFile(db, orgId, factsOf(upload)));
  await putClaimedFile(claimed.storageKey, upload.bytes);
  await scope((db) =>
    confirmFile(db, orgId, {
      fileId: claimed.id,
      storageKey: claimed.storageKey,
    }),
  );
  return claimed;
}
