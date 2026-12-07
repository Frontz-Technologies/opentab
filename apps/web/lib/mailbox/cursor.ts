/** Stored in `connector_sync_state.cursor_json` for `mailbox:<id>`. */
export interface MailboxCursor {
  folder: string;
  /** A bigint in imapflow, kept as a decimal string for JSON. */
  uidValidity: string;
  lastUid: number;
  /** A message whose handler failed, and how many runs in a row. */
  failedUid?: number;
  failCount?: number;
  /**
   * The first read of a folder: only mail up to `upTo` that is newer than
   * `since` (an ISO date) is read, over as many runs as it takes. Mail above
   * `upTo` arrived later and is read without a date filter.
   */
  backlog?: { upTo: number; since: string };
}

export type CursorDecision =
  | { mode: "first_run"; since: Date; reset: boolean }
  | { mode: "resume"; fromUid: number }
  | { mode: "idle" };

const DAY_MS = 24 * 60 * 60 * 1000;

function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/**
 * Reads the stored JSON. Anything malformed, a broken backlog included, counts
 * as "no cursor".
 */
export function parseCursor(json: unknown): MailboxCursor | null {
  if (typeof json !== "object" || json === null) return null;
  const j = json as Record<string, unknown>;
  if (typeof j.folder !== "string" || !isCount(j.lastUid)) return null;
  if (typeof j.uidValidity !== "string" || !/^\d+$/.test(j.uidValidity)) {
    return null;
  }
  const cursor: MailboxCursor = {
    folder: j.folder,
    uidValidity: j.uidValidity,
    lastUid: j.lastUid,
  };
  if (isCount(j.failedUid) && isCount(j.failCount)) {
    cursor.failedUid = j.failedUid;
    cursor.failCount = j.failCount;
  }
  if (j.backlog === undefined || j.backlog === null) return cursor;
  // A backlog that cannot be read would lose the age filter: start over.
  const b = j.backlog as Record<string, unknown>;
  if (
    typeof b !== "object" ||
    !isCount(b.upTo) ||
    typeof b.since !== "string" ||
    Number.isNaN(new Date(b.since).getTime())
  ) {
    return null;
  }
  cursor.backlog = { upTo: b.upTo, since: b.since };
  return cursor;
}

/**
 * Decides where a run starts. A changed `uidValidity` (the server renumbered
 * the folder) or a changed folder drops `lastUid` and re-reads the age window;
 * duplicates are caught by the ingest dedupe, not here.
 */
export function decideCursor(
  stored: MailboxCursor | null,
  mailbox: { uidValidity: bigint; uidNext: number | undefined },
  folder: string,
  now: Date,
  maxAgeDays: number,
): CursorDecision {
  const since = new Date(now.getTime() - maxAgeDays * DAY_MS);
  if (!stored) return { mode: "first_run", since, reset: false };
  if (
    stored.folder !== folder ||
    stored.uidValidity !== mailbox.uidValidity.toString()
  ) {
    return { mode: "first_run", since, reset: true };
  }
  if (
    typeof mailbox.uidNext === "number" &&
    mailbox.uidNext - 1 <= stored.lastUid
  ) {
    return { mode: "idle" };
  }
  return { mode: "resume", fromUid: stored.lastUid + 1 };
}
