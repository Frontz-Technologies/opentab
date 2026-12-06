import type { UIMessage } from "ai";

/** One row of the thread picker. `updatedAt` is an ISO string. */
export type ThreadSummary = {
  id: string;
  title: string;
  updatedAt: string;
};

/** A thread with its saved messages, as the browser receives it. */
export type LoadedThread = {
  id: string;
  title: string;
  messages: UIMessage[];
};

/**
 * Why `saveThread` did not write. `conflict`: the thread changed since it
 * was read (or is gone).
 */
export type SaveResult = "saved" | "not_found" | "too_large" | "conflict";

/** A loaded thread plus the stored text it was read from. */
export type VersionedThread = LoadedThread & { version: string };

/** Why an incoming chat message was refused. */
export type MergeFailure =
  | "bad_message"
  | "bad_role"
  | "duplicate_id"
  | "approval_pending"
  | "no_matching_approval"
  | "too_long"
  | "thread_full";

export type MergeResult =
  | { ok: true; messages: UIMessage[] }
  | { ok: false; code: MergeFailure };

/** Outcome of preparing one chat turn on the server. */
export type PreparedTurn =
  | { ok: true; threadId: string; messages: UIMessage[] }
  | { ok: false; status: 400 | 404 | 409 | 413; message: string };
