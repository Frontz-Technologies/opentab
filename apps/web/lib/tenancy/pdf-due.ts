import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import {
  inboxItems,
  INBOX_ITEM_PDF_STATE,
  INBOX_ITEM_SOURCE,
  INBOX_ITEM_STATUS,
} from "@opentab/db/schema";

/** The inbox sources whose records carry a provider PDF link. */
export const PDF_SOURCES = [
  INBOX_ITEM_SOURCE.MYDATA_RECEIVED,
  INBOX_ITEM_SOURCE.MYDATA_TRANSMITTED,
];

/** A linked record still waiting for its PDF, due at `now`; shared with the system lookup. */
export function pdfDue(now: Date) {
  return and(
    eq(inboxItems.status, INBOX_ITEM_STATUS.MATCHED),
    inArray(inboxItems.source, PDF_SOURCES),
    isNull(inboxItems.fileId),
    or(
      isNull(inboxItems.pdfState),
      eq(inboxItems.pdfState, INBOX_ITEM_PDF_STATE.PENDING),
    ),
    or(
      isNull(inboxItems.pdfNextAttemptAt),
      lte(inboxItems.pdfNextAttemptAt, now),
    ),
  );
}
