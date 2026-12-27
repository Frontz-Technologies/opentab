// Keeps the code of the last failed build on the stored row, so the inbox can
// say why the record was not stored. Only a code is written, never a message.

import { and, eq } from "drizzle-orm";
import {
  INBOUND_BUILD_FAILURE_CODES,
  INBOUND_DOCUMENT_STATUS,
  inboundDocuments,
  type InboundBuildFailure,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";
import { createLogger } from "@/lib/logging";
import { BuildError } from "./received-builder";

const log = createLogger("mydata-build-failure");

const known = (code: string): code is InboundBuildFailure =>
  (INBOUND_BUILD_FAILURE_CODES as readonly string[]).includes(code);

/**
 * Writes the code of `err` on the row of `source` and `mark` (null for a code
 * the inbox does not explain). Never throws: the sync and its first error
 * matter more than this note.
 */
export async function noteBuildFailure(
  db: Db,
  orgId: string,
  source: string,
  mark: string,
  err: unknown,
): Promise<void> {
  const code = err instanceof BuildError ? err.code : "";
  try {
    await db
      .update(inboundDocuments)
      .set({ buildFailure: known(code) ? code : null })
      .where(
        and(
          eq(inboundDocuments.orgId, orgId),
          eq(inboundDocuments.source, source),
          eq(inboundDocuments.externalRef, mark),
          eq(inboundDocuments.status, INBOUND_DOCUMENT_STATUS.UNMATCHED),
        ),
      );
  } catch {
    log.warn("build failure not noted");
  }
}
