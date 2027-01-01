import { and, eq } from "drizzle-orm";
import { inboxItems } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import type { IngestOptions, StoredRow } from "@/lib/inbox/ingest";
import { settleStoredRow } from "@/lib/inbox/settle";
import type { IngestOutcome } from "@/lib/inbox";

/** The one way a test stores and settles a source record. */
export { ingestSourceRecord, resumeSourceRecord } from "@/lib/inbox";

const mark = (
  orgId: string,
  id: string,
  set: { toBeSettled: boolean; manualOnly?: boolean },
) =>
  inOrg({ orgId }, (db) =>
    db
      .update(inboxItems)
      .set(set)
      .where(and(eq(inboxItems.orgId, orgId), eq(inboxItems.id, id))),
  );

/** As a crash between the store and the settle leaves a row. */
export const leaveUnsettled = (orgId: string, rowId: string) =>
  mark(orgId, rowId, { toBeSettled: true, manualOnly: false });

/** Marks a row as a store or refresh does and settles it; `duplicate` when it is not to be settled. */
export const settleRow = async (
  orgId: string,
  row: StoredRow,
  options: IngestOptions = {},
): Promise<IngestOutcome> => {
  await mark(orgId, row.id, {
    toBeSettled: true,
    ...(options.manualOnly && { manualOnly: true }),
  });
  return (
    (await settleStoredRow(orgId, row, options)) ?? {
      kind: "duplicate",
      inboxItemId: row.id,
    }
  );
};
