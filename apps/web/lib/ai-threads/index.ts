/**
 * AI threads module: saved assistant conversations, one row per thread,
 * private to the user who started it within one organisation.
 *
 * Server code uses the functions. Client components may import types only
 * (`import type`); the store reaches the database and must never end up in a
 * client bundle.
 *
 * @example
 *   import { createThread, listThreads } from "@/lib/ai-threads";
 *
 *   await createThread(orgId, userId, threadId, "First question");
 *   const threads = await listThreads(orgId, userId);
 */

/** Per-user thread storage. Every call takes the org and the user. */
export {
  createThread,
  deleteThread,
  listThreads,
  loadThread,
  saveThread,
} from "./store";

/** Pure helpers on the stored history. */
export {
  deriveTitle,
  mergeIncomingMessage,
  placeReply,
  sanitizeForSave,
  shortenReply,
} from "./messages";

export { AI_THREAD_LIMITS } from "./limits";
export type {
  LoadedThread,
  MergeFailure,
  MergeResult,
  PreparedTurn,
  SaveResult,
  ThreadSummary,
} from "./types";
