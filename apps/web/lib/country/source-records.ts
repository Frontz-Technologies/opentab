import type { InboxItem } from "@opentab/db/schema";
import { MYDATA_SOURCES, type IngestOptions } from "@/lib/inbox";
import { settleOptionsOfRow } from "./providers/gr/integrations/mydata";

/** The reader of a stored row, by its source: what booking needs to build the document. */
export function sourceSettleOptions(row: InboxItem): IngestOptions {
  return MYDATA_SOURCES.includes(row.source) ? settleOptionsOfRow(row) : {};
}
