import type { UIMessage } from "ai";

function toolNameOf(part: UIMessage["parts"][number]): string | null {
  if (part.type === "dynamic-tool")
    return (part as { toolName: string }).toolName;
  return part.type.startsWith("tool-") ? part.type.slice(5) : null;
}

/**
 * A saved thread can hold tool parts for tools this turn does not offer (the
 * user's role changed); sending them makes the provider reject the result.
 * Returns a copy; text is kept.
 */
export function dropUnknownToolParts(
  messages: UIMessage[],
  toolNames: ReadonlySet<string>,
): UIMessage[] {
  const out: UIMessage[] = [];
  for (const message of messages) {
    const parts = message.parts.filter((part) => {
      const name = toolNameOf(part);
      return name === null || toolNames.has(name);
    });
    if (parts.length === message.parts.length) {
      out.push(message);
    } else if (parts.some((part) => part.type !== "step-start")) {
      out.push({ ...message, parts });
    }
  }
  return out;
}
