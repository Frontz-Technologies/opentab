import type { UIMessage } from "ai";

/**
 * Only the provider that wrote reasoning parts can read them, so only the turn
 * in progress keeps them: its tool calls continue on that provider.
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
