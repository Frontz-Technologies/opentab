import { INBOUND_DOCUMENT_STATUS } from "@opentab/db/schema";

/** Where a stored file is in being read. Kept in `raw_payload_json.read`. */
export const READ_STATE = {
  PENDING: "pending",
  NO_AI: "no_ai",
  STOPPED: "stopped",
  FAILED: "failed",
  INCOMPLETE: "incomplete",
  DONE: "done",
} as const;
export type StoredReadState = (typeof READ_STATE)[keyof typeof READ_STATE];

/** What a person should see for a row that holds a file nobody has read. */
export type ReadState = "reading" | "waiting_ai" | "stopped" | "unreadable";

/** A file still `pending` after this long is taken as lost, not being read. */
export const PENDING_MAX_MS = 60 * 60 * 1000;

const STORED = new Set<string>(Object.values(READ_STATE));

/** The stored read state of a payload, or null when it holds none we know. */
export function storedReadState(payload: unknown): StoredReadState | null {
  if (typeof payload !== "object" || payload === null) return null;
  const read = (payload as { read?: unknown }).read;
  if (typeof read !== "object" || read === null) return null;
  const state = (read as { state?: unknown }).state;
  return typeof state === "string" && STORED.has(state)
    ? (state as StoredReadState)
    : null;
}

/**
 * The display state of a row, or null when it needs no reading: it has an
 * amount, or it is not an open (UNMATCHED) row. A row with no state at all
 * counts as `pending`, with its fetch time as the start.
 */
export function readStateOf(
  row: {
    status: number;
    amount: string | null;
    rawPayloadJson: unknown;
    fetchedAt: Date | null;
  },
  now: Date,
): ReadState | null {
  if (row.amount !== null || row.status !== INBOUND_DOCUMENT_STATUS.UNMATCHED) {
    return null;
  }
  switch (storedReadState(row.rawPayloadJson) ?? READ_STATE.PENDING) {
    case READ_STATE.NO_AI:
      return "waiting_ai";
    case READ_STATE.STOPPED:
      return "stopped";
    case READ_STATE.FAILED:
    case READ_STATE.INCOMPLETE:
      return "unreadable";
    case READ_STATE.DONE:
      return null;
    default: {
      const since = row.fetchedAt?.getTime() ?? 0;
      return now.getTime() - since < PENDING_MAX_MS ? "reading" : "unreadable";
    }
  }
}
