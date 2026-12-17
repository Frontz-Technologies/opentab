import { and, eq } from "drizzle-orm";
import { inboundDocuments } from "@opentab/db/schema";
import type { Tx } from "./link";

/**
 * Holds a row lock on a source record until the transaction ends, in the same
 * order as `claimRow`, so two paths on one record queue on the record. With
 * `status`, a row in any other status counts as not found.
 */
export async function lockInboundRow(
  tx: Tx,
  orgId: string,
  rowId: string,
  where: { status?: number } = {},
): Promise<boolean> {
  const rows = await tx
    .select({ id: inboundDocuments.id })
    .from(inboundDocuments)
    .where(
      and(
        eq(inboundDocuments.id, rowId),
        eq(inboundDocuments.orgId, orgId),
        where.status === undefined
          ? undefined
          : eq(inboundDocuments.status, where.status),
      ),
    )
    .for("update");
  return rows.length > 0;
}
