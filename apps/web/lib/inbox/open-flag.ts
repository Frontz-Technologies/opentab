import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_STATUS,
  type DocumentFlagKind,
} from "@opentab/db/schema";
import type { Db } from "@opentab/db";

/**
 * The open card of a kind on a record. A unique index allows one open card per
 * kind and record, so insert with onConflictDoNothing() and read back the
 * winner.
 */
export async function openFlagId(
  db: Db,
  orgId: string,
  inboxItemId: string,
  kind: DocumentFlagKind,
): Promise<string> {
  const [open] = await db
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboxItemId, inboxItemId),
        eq(documentFlags.kind, kind),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  if (!open) throw new Error("The open card is gone");
  return open.id;
}
