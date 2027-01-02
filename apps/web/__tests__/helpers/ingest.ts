import { and, eq } from "drizzle-orm";
import type { Db } from "@opentab/db";
import { inboxItems, type InboxItem } from "@opentab/db/schema";
import { inOrg } from "@/lib/tenancy";
import {
  BuildError,
  noteBuildFailure,
  completeSourceRecord as complete,
  correctInTurn,
  ingestSourceRecord as store,
  OrgLockTimeoutError,
  priceCorrection,
  priceStoredRow,
  settleInTurn,
  type IngestOptions,
  type IngestOutcome,
  type Pricing,
  type RefreshRecord,
} from "@/lib/inbox";
import type { StoredRow } from "@/lib/inbox/ingest";
import type { Correction } from "@/lib/inbox/refresh-stored-row";
import type { SettleResult } from "@/lib/inbox/settle";

const BOOKS = ["period_closed", "supplier_required", "too_many_decimals"];

/** As the commands: the books' refusal is undone, noted and answered as unmatched. */
async function settleAsCommand(
  db: Db,
  orgId: string,
  rowId: string,
  pricing: Pricing | null,
  options: IngestOptions,
): Promise<SettleResult> {
  let row: InboxItem | undefined;
  try {
    return await db.transaction((tx) =>
      settleInTurn(tx, orgId, rowId, pricing, (found) => {
        row = found;
        return options;
      }),
    );
  } catch (err) {
    // A reader's own refusal reaches the test.
    if (!(err instanceof BuildError) || !BOOKS.includes(err.code)) throw err;
    if (!row?.externalRef) throw err;
    await noteBuildFailure(db, orgId, row.source, row.externalRef, err);
    return { kind: "unmatched", inboxItemId: rowId };
  }
}

/** The one way a test books with its own reader; null when the row is not to be settled. */
export async function resumeSourceRecord(
  orgId: string,
  rowId: string,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  const pricing = await priceStoredRow(orgId, rowId);
  const out = await inOrg({ orgId }, (db) =>
    settleAsCommand(db, orgId, rowId, pricing, options),
  );
  return out.kind === "unchanged" ? null : out;
}

/** The one way a test stores and settles a source record. */
export const ingestSourceRecord = (
  orgId: string,
  input: Parameters<typeof store>[1],
  options: IngestOptions = {},
) =>
  store(orgId, input, options, {
    book: (id) => resumeSourceRecord(orgId, id, options),
    correct: (id, record) => refreshStoredRow(orgId, id, record, options),
  });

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

/** The store of a re-read record, followed in the same write. */
export async function refreshStoredRow(
  orgId: string,
  id: string,
  record: RefreshRecord,
  options: IngestOptions = {},
): Promise<IngestOutcome | null> {
  const pricing = await priceCorrection(orgId, id, record, options.manualOnly);
  const out = await inOrg<Correction | SettleResult>({ orgId }, async (db) => {
    const optionsFor = () => options;
    const stored = await correctInTurn(
      db,
      orgId,
      id,
      record,
      options.manualOnly,
      optionsFor,
    );
    return stored.kind === "settle"
      ? settleAsCommand(db, orgId, id, pricing, options)
      : stored;
  });
  return "inboxItemId" in out ? out : null;
}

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
