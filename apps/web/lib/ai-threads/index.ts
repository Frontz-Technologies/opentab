/**
 * Saved assistant conversations, private to one user in one organisation.
 * Server owns history: prepareTurn accepts only new user text or an approval
 * yes/no, so replayed history cannot fake an approval. Client code may import
 * types only.
 *
 * @example
 *   import { prepareTurn, saveOnEnd } from "@/lib/ai-threads";
 *
 *   const turn = await prepareTurn(orgId, userId, await req.json());
 *   if (!turn.ok) return new Response(turn.message, { status: turn.status });
 *   // ...stream with onEnd: saveOnEnd(orgId, userId, turn.threadId, afterId)
 *   // where afterId is the id of the last message in turn.messages
 */

/** Per-user thread storage. Every call takes the org and the user. */
export {
  createThread,
  deleteThread,
  listThreads,
  loadThread,
  saveThread,
} from "./store";

/** Request handling for the chat route. */
export { prepareTurn } from "./prepare-turn";
export { saveOnEnd } from "./save-on-end";
export { describeError } from "./describe-error";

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
