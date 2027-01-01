import { and, eq } from "drizzle-orm";
import { inboxItems } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import {
  completeSourceRecord as complete,
  ingestSourceRecord as store,
  OrgLockTimeoutError,
  priceStoredRow,
  settleInTurn,
  type IngestOptions,
  type IngestOutcome,
} from "@/lib/inbox";
import type { StoredRow } from "@/lib/inbox/ingest";
import { refreshStoredRow as refresh } from "@/lib/inbox/refresh-stored-row";

/** The one way a test books with its own reader; null when the row is not to be settled. */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  const pricing = await priceStoredRow(orgId, rowId);
  const out = await inOrg({ orgId }, (db) =>
    settleInTurn(db, orgId, rowId, pricing, () => options),
  );
  return out.kind === "unchanged" ? null : out;
}

/** The one way a test stores and settles a source record. */
export const ingestSourceRecord = (
  orgId: string,
  input: Parameters<typeof store>[1],
  options: IngestOptions = {},
) =>
  store(orgId, input, options, (id) => resumeSourceRecord(orgId, id, options));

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
    (await resumeSourceRecord(orgId, row.id, options)) ?? {
      kind: "duplicate",
      inboxItemId: row.id,
    }
  );
};

/** The store of a re-read record, booked again when it changed. */
export const refreshStoredRow = (
  orgId: string,
  id: string,
  record: Parameters<typeof refresh>[2],
  options: IngestOptions = {},
) =>
  refresh(
    orgId,
    id,
    record,
    (rowId) => resumeSourceRecord(orgId, rowId, options),
    options,
  );

/** The store of a file's reading, then its booking as the mail job does it. */
export async function completeSourceRecord(
  ...args: Parameters<typeof complete>
) {
  const [orgId, inboxItemId] = args;
  const { kind } = await complete(...args);
  if (kind === "not_found") return { kind } as const;
  if (kind === "duplicate") return { kind, inboxItemId } as const;
  try {
    const out = await resumeSourceRecord(orgId, inboxItemId);
    return out ?? ({ kind: "duplicate", inboxItemId } as const);
  } catch (err) {
    if (!(err instanceof OrgLockTimeoutError)) throw err;
    return { kind: "busy", inboxItemId } as const;
  }
}
