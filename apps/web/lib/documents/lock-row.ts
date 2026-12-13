import { and, eq } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import type { Tx } from "./link";

/**
 * Holds a row lock on a source record until the transaction ends. A path that
 * makes a draft expense for a record takes this lock before the draft takes a
 * number, the same order as `claimRow`. Two paths on one record then queue on
 * the record and never wait on each other across the record and the sequence.
 */
export async function lockInboundRow(
  tx: Tx,
  orgId: string,
  rowId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(eq(inboundDocuments.id, rowId), eq(inboundDocuments.orgId, orgId)),
    )
    .for("update");
  return rows.length > 0;
}
