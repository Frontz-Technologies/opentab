import { and, eq } from "drizzle-orm";
import { documentFlags, DOCUMENT_FLAG_STATUS } from "@opentab/db/schema";
import type { db } from "@/lib/db";

/**
 * The open card of a kind on a record. A unique index allows one open card per
 * kind and record, so insert with onConflictDoNothing() and read back the
 * winner.
 */
export async function openFlagId(
  executor: Pick<typeof db, "select">,
  orgId: string,
  inboundDocumentId: string,
  kind: string,
): Promise<string> {
  const [open] = await executor
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, orgId),
        eq(documentFlags.inboundDocumentId, inboundDocumentId),
        eq(documentFlags.kind, kind),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  if (!open) throw new Error("The open card is gone");
  return open.id;
}
