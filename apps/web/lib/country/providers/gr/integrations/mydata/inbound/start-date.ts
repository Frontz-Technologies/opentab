import type { Db } from "@opentab/db";
import { companyToday } from "@/lib/inbox";
import { MydataInboundError } from "@opentab/country-gr/mydata";
import { loadMydataConfig } from "./credentials";
import {
  accountKeyFor,
  type MydataCursor,
  cursorForIdentity,
  isValidStartDate,
  parseCursor,
  withStartDate,
} from "./cursor";
import {
  ALL_MYDATA_CONNECTORS,
  ensureSyncState,
  MYDATA_CONNECTOR,
  readSyncState,
  saveCursor,
} from "./sync-state";

const MAX_TRIES = 3;

export type SetStartDateResult =
  | { ok: true }
  | { ok: false; reason: "busy" | "invalid_start_date" | "no_credentials" };

/**
 * Rewrites each direction's cursor with `change`, bumping the revision so a run
 * in progress stops without writing. Answers `no_credentials` when the
 * organisation has no myDATA login that can be read.
 */
async function updateCursors(
  db: Db,
  orgId: string,
  startDate: string,
  change: (cursor: MydataCursor) => MydataCursor,
): Promise<SetStartDateResult> {
  let config;
  try {
    config = await loadMydataConfig(db, orgId);
  } catch (err) {
    if (!(err instanceof MydataInboundError)) throw err;
    return { ok: false, reason: "no_credentials" };
  }
  const identity = {
    startDate,
    environment: config.environment,
    accountKey: accountKeyFor(config.aadeUserId, config.environment),
  };
  for (const connector of ALL_MYDATA_CONNECTORS) {
    await ensureSyncState(db, orgId, connector);
    let saved = false;
    for (let i = 0; i < MAX_TRIES && !saved; i++) {
      const state = await readSyncState(db, orgId, connector);
      const { cursor } = cursorForIdentity(state?.rawCursor, identity);
      const next = { ...change(cursor), rev: cursor.rev + 1 };
      saved = await saveCursor(db, orgId, connector, next, state?.rev ?? null);
    }
    if (!saved) return { ok: false, reason: "busy" };
  }
  return { ok: true };
}

/**
 * Sets the earliest issue date the sync keeps, for every direction. Earlier
 * resets the baseline to zero and rescans; later only filters.
 */
export async function setStartDate(
  db: Db,
  orgId: string,
  date: string,
  today: string,
): Promise<SetStartDateResult> {
  if (!isValidStartDate(date, today)) {
    return { ok: false, reason: "invalid_start_date" };
  }
  return updateCursors(db, orgId, date, (cursor) =>
    withStartDate(cursor, date),
  );
}

/**
 * Reads the whole history again from the saved start date: baseline and
 * token go back to zero. Safe to repeat, as every document is stored once.
 */
export async function rescanHistory(
  db: Db,
  orgId: string,
): Promise<SetStartDateResult> {
  // Keep the saved start date, also when the credentials moved to another
  // environment and the cursor starts afresh.
  const saved = parseCursor(
    (await readSyncState(db, orgId, MYDATA_CONNECTOR.received))?.rawCursor,
  )?.startDate;
  const startDate =
    saved ?? `${(await companyToday(db, orgId)).slice(0, 4)}-01-01`;
  return updateCursors(db, orgId, startDate, (c) => ({
    ...c,
    baselineMark: "0",
    maxMarkSeen: "0",
    continuation: null,
    partial: false,
    attempts: {},
    replayFrom: null,
  }));
}
