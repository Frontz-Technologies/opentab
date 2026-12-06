/** Caps that keep one user's chat history small and bounded. */
export const AI_THREAD_LIMITS = {
  /** Threads kept per user and organisation; the oldest is pruned. */
  maxThreads: 50,
  /** Messages in one thread. */
  maxMessages: 100,
  /** Size of the stored JSON of one thread, in bytes. */
  maxJsonBytes: 512 * 1024,
  maxTitleChars: 60,
  /** Text of one user message, in characters. */
  maxUserTextChars: 4000,
  /** Reason text kept from an approval response. */
  maxApprovalReasonChars: 500,
} as const;
