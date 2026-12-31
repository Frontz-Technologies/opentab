import { and, eq, getTableColumns, isNotNull, sql } from "drizzle-orm";
import { files, inboxItems, type InboxItem } from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/** An item with what is known of its file; the key is null when no bytes are stored. */
export type InboxItemWithFile = InboxItem & {
  fileName: string | null;
  mimeType: string | null;
  storageKey: string | null;
};

/** The file of an item: the join condition of `inbox_item` and `file`. */
export const itemFileJoin = and(
  eq(files.orgId, inboxItems.orgId),
  eq(files.id, inboxItems.fileId),
);

/** Items with their file columns; the caller adds the `where`. */
export const selectItemsWithFile = (db: Db) =>
  db
    .select({
      ...getTableColumns(inboxItems),
      fileName: files.originalName,
      mimeType: files.mimeType,
      storageKey: sql<
        string | null
      >`case when ${files.storedAt} is not null then ${files.storageKey} end`,
    })
    .from(inboxItems)
    .leftJoin(files, itemFileJoin);

/** True when the bytes of this file are in storage. */
export async function isFileStored(
  db: Db,
  orgId: string,
  fileId: string | null,
): Promise<boolean> {
  if (!fileId) return false;
  const [row] = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.orgId, orgId),
        eq(files.id, fileId),
        isNotNull(files.storedAt),
      ),
    );
  return !!row;
}
