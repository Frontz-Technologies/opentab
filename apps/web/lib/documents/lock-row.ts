import { and, eq } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import type { Tx } from "./link";

/**
 * Holds a row lock on a source record until the transaction ends, in the same
 * order as `claimRow`, so two paths on one record queue on the record.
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
