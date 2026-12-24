import type { UIMessage } from "ai";

/**
 * Reasoning parts carry ids, signatures and encrypted blobs that only the
 * provider that wrote them can read. A thread that moved to another provider
 * would send them as foreign data (and the SDK prints the part as a warning).
 * Only the turn in progress keeps its reasoning: from the last user message
 * on, tool calls and approvals still continue on the provider that began them.
 * Returns a copy; text and tool parts are kept.
 */
export function dropStaleReasoning(messages: UIMessage[]): UIMessage[] {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) => {
    if (index > lastUser) return message;
    const parts = message.parts.filter((part) => part.type !== "reasoning");
    return parts.length === message.parts.length
      ? message
      : { ...message, parts };
  });
}
