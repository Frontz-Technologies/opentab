import { loadMydataConfig } from "./credentials";
import {
  accountKeyFor,
  cursorForIdentity,
  isValidStartDate,
  withStartDate,
} from "./cursor";
import {
  ALL_MYDATA_CONNECTORS,
  ensureSyncState,
  readSyncState,
  saveCursor,
} from "./sync-state";

const MAX_TRIES = 3;

export type SetStartDateResult = { ok: true } | { ok: false; reason: string };

/**
 * Sets the first issue date the sync keeps, for every direction. Moving it
 * earlier rescans from the start (the baseline goes back to zero); moving it
 * later only changes the local filter. The save bumps the cursor revision, so
 * a run that is in progress stops without writing and the next run uses the
 * new date. Throws `no_credentials` when the organisation has no active
 * myDATA credentials, as the cursor belongs to a credential.
 */
export async function setStartDate(
  orgId: string,
  date: string,
  now: Date = new Date(),
): Promise<SetStartDateResult> {
  if (!isValidStartDate(date, now.toISOString().slice(0, 10))) {
    return { ok: false, reason: "invalid_start_date" };
  }
  const config = await loadMydataConfig(orgId);
  const identity = {
    startDate: date,
    environment: config.environment,
    accountKey: accountKeyFor(config.aadeUserId, config.environment),
  };
  for (const connector of ALL_MYDATA_CONNECTORS) {
    await ensureSyncState(orgId, connector);
    let saved = false;
    for (let i = 0; i < MAX_TRIES && !saved; i++) {
      const state = await readSyncState(orgId, connector);
      const { cursor } = cursorForIdentity(state?.rawCursor, identity);
      const next = { ...withStartDate(cursor, date), rev: cursor.rev + 1 };
      saved = await saveCursor(orgId, connector, next, state?.rev ?? null);
    }
    if (!saved) return { ok: false, reason: "busy" };
  }
  return { ok: true };
}
