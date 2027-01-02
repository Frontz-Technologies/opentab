import { INBOX_ITEM_SOURCE, type InboxItem } from "@opentab/db/schema";
import type { IngestOptions } from "@/lib/inbox";
import type { Db } from "@opentab/db";
import { mydataReader } from "./providers/gr/integrations/mydata";

/** The reader of a stored row, by its source: what booking needs to build the document. */
export function sourceSettleOptions(row: InboxItem): IngestOptions {
  // A mailed file is drafted from its own columns.
  if (row.source === INBOX_ITEM_SOURCE.MAILBOX) return {};
  return readerOf(row).read(row);
}

const readerOf = (row: InboxItem) => {
  const reader = [mydataReader].find((r) => r.sources.includes(row.source));
  if (!reader) throw new Error(`No reader for the source ${row.source}`);
  return reader;
};

/** What a stored record answers about our sent `documentId`. */
export const answerSentCopy = (
  db: Db,
  orgId: string,
  row: InboxItem,
  documentId: string,
) => readerOf(row).answerSentCopy(db, orgId, row, documentId);

export const creditedReferences = (row: InboxItem) =>
  readerOf(row).creditedReferences(row);
