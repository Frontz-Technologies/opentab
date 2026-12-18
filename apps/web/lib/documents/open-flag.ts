import { and, eq } from "drizzle-orm";
import {
  documentFlags,
  DOCUMENT_FLAG_STATUS,
  type NewDocumentFlag,
} from "@opentab/db/schema";
import type { db } from "@/lib/db";

/**
 * The one way to raise an open card: one open card of a kind per record is
 * kept by a unique index, so two raises at once leave one flag and both get
 * its id. `created` is false for the one that lost.
 */
export async function insertOpenFlag(
  executor: Pick<typeof db, "insert" | "select">,
  values: NewDocumentFlag,
): Promise<{ id: string; created: boolean }> {
  const [inserted] = await executor
    .insert(documentFlags)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: documentFlags.id });
  if (inserted) return { id: inserted.id, created: true };
  const [open] = await executor
    .select({ id: documentFlags.id })
    .from(documentFlags)
    .where(
      and(
        eq(documentFlags.orgId, values.orgId),
        eq(documentFlags.inboundDocumentId, values.inboundDocumentId as string),
        eq(documentFlags.kind, values.kind),
        eq(documentFlags.status, DOCUMENT_FLAG_STATUS.OPEN),
      ),
    );
  if (!open) throw new Error("The open card is gone");
  return { id: open.id, created: false };
}
