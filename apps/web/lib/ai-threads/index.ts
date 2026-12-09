/**
 * AI threads module: saved assistant conversations, one row per thread,
 * private to the user who started it within one organisation.
 *
 * The server owns the history. The browser sends a thread id and one new
 * message; `prepareTurn` merges it into the stored thread and takes from it
 * only the text of a user message or the yes/no of an approval the server
 * issued. Past messages, tool inputs, tool results and approval signatures
 * always come from our own rows, so a replayed history cannot fake an
 * approval.
 *
 * Server code (the chat route, Server Actions) uses the functions. Client
 * components may import types only (`import type`); the store reaches the
 * database and must never end up in a client bundle.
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
