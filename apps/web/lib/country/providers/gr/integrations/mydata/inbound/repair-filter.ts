// Rows the repair step selects.

import { and, eq, notInArray, type SQL } from "drizzle-orm";
import { inboxItems, INBOX_ITEM_SOURCE } from "@opentab/db/schema";
import { settleableRows } from "@/lib/inbox";
import type { MydataCursor } from "./cursor";
import { isExhausted } from "./cursor-advance";
import type { MydataDirection } from "./mapper";

/** MARKs that failed five times and are left for the user. */
function gaveUpMarks(cursor: MydataCursor): string[] {
  return Object.keys(cursor.attempts).filter((m) => isExhausted(cursor, m));
}

/** Rows a sync still has to settle: settleable, and not a failed or skipped MARK. */
export function repairableRows(
  orgId: string,
  direction: MydataDirection,
  cursor: MydataCursor,
  skip: ReadonlySet<string> = new Set(),
): SQL {
  const left = [...gaveUpMarks(cursor), ...skip];
  return and(
    settleableRows(orgId),
    eq(
      inboxItems.source,
      direction === "received"
        ? INBOX_ITEM_SOURCE.MYDATA_RECEIVED
        : INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
    ),
    left.length > 0 ? notInArray(inboxItems.externalRef, left) : undefined,
  ) as SQL;
}
