import type { UIMessage } from "ai";

function toolNameOf(part: UIMessage["parts"][number]): string | null {
  if (part.type === "dynamic-tool")
    return (part as { toolName: string }).toolName;
  return part.type.startsWith("tool-") ? part.type.slice(5) : null;
}

/**
 * Copy of the history without tool parts whose tool is no longer offered
 * (an older version of the app saved them). Sending them would make the
 * provider reject a result for a tool it was not given. Text is kept; a
 * message left with nothing but step markers is dropped. The saved thread
 * is not changed.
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
