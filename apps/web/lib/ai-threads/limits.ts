/** Caps that keep one user's chat history small and bounded. */
export const AI_THREAD_LIMITS = {
  /** Threads kept per user and organisation; the oldest is pruned. */
  maxThreads: 50,
  /** Messages in one thread. Only a new user message is refused past this. */
  maxMessages: 100,
  /** Stored JSON of one thread, in bytes. Same rule as `maxMessages`. */
  maxJsonBytes: 512 * 1024,
  /** Room left under `maxJsonBytes` for the reply to an accepted message. */
  replyHeadroomBytes: 128 * 1024,
  /** Far above the caps: a runaway reply is shortened past this, never dropped. */
  hardMaxMessages: 400,
  hardMaxJsonBytes: 4 * 1024 * 1024,
  /** Text kept per part of a reply that had to be shortened. */
  shortenedTextChars: 4000,
  maxTitleChars: 60,
  /** Text of one user message, in characters. */
  maxUserTextChars: 4000,
  /** Reason text kept from an approval response. */
  maxApprovalReasonChars: 500,
} as const;
