// Keeps the code of the last failed build on the stored row, so the inbox can
// say why the record was not stored. Only a code is written, never a message.

import { and, eq } from "drizzle-orm";
import {
  INBOX_BUILD_FAILURE_CODES,
  INBOX_ITEM_STATUS,
  inboxItems,
  type InboxBuildFailure,
  type InboxItemSource,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { BuildError } from "./build-error";

const log = createLogger("inbox-build-failure");

const known = (code: string): code is InboxBuildFailure =>
  (INBOX_BUILD_FAILURE_CODES as readonly string[]).includes(code);

/**
 * Writes the code of `err` on the row of `source` and `mark` (null for a code
 * the inbox does not explain). Never throws: the sync and its first error
 * matter more than this note.
 */
export async function noteBuildFailure(
  db: Db,
  orgId: string,
  source: InboxItemSource,
  mark: string,
  err: unknown,
): Promise<void> {
  const code = err instanceof BuildError ? err.code : "";
  try {
    // A savepoint: a failed note must not abort the caller's transaction.
    await db.transaction((tx) =>
      tx
        .update(inboxItems)
        .set({ buildFailure: known(code) ? code : null })
        .where(
          and(
            eq(inboxItems.orgId, orgId),
            eq(inboxItems.source, source),
            eq(inboxItems.externalRef, mark),
            eq(inboxItems.status, INBOX_ITEM_STATUS.UNMATCHED),
          ),
        ),
    );
  } catch {
    log.warn("build failure not noted");
  }
}
