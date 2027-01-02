import { INBOX_ITEM_SOURCE, type InboxItem } from "@opentab/db/schema";
import type { IngestOptions } from "@/lib/inbox";
import { mydataReader } from "./providers/gr/integrations/mydata";

/** The reader of a stored row, by its source: what booking needs to build the document. */
export function sourceSettleOptions(row: InboxItem): IngestOptions {
  // A mailed file is drafted from its own columns.
  if (row.source === INBOX_ITEM_SOURCE.MAILBOX) return {};
  return readerOf(row).read(row);
}

export const readerOf = (row: InboxItem) => {
  const reader = [mydataReader].find((r) => r.sources.includes(row.source));
  if (!reader) throw new Error(`No reader for the source ${row.source}`);
  return reader;
};
