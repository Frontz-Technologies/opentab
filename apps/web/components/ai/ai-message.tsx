"use client";

import { isToolUIPart, type UIMessage } from "ai";
import { useTranslations } from "next-intl";
import { AiMarkdown } from "@/components/ai/ai-markdown";
import { AiToolResult } from "@/components/ai/ai-tool-result";
import { useAiChat } from "@/components/ai/ai-chat-provider";

type AiMessageProps = {
  message: UIMessage;
};

/** True when the message has text or a tool card to show. */
export function hasVisibleContent(message: UIMessage): boolean {
  return message.parts.some(
    (part) =>
      (part.type === "text" && part.text.length > 0) || isToolUIPart(part),
  );
}

export function AiMessage({ message }: AiMessageProps) {
  const { addToolApprovalResponse, status } = useAiChat();
  const t = useTranslations("ai.threads.notes");

  if (message.role === "user") {
    const text = message.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("");
    return (
      <div className="ml-auto max-w-[85%] rounded-2xl bg-surface-container-high px-4 py-3 text-sm [overflow-wrap:anywhere] text-on-surface">
        {text}
      </div>
    );
  }

  if (!hasVisibleContent(message)) return null;

  const isBusy = status === "submitted" || status === "streaming";

  return (
    <div
      data-testid="ai-assistant-message"
      className="max-w-[92%] space-y-3 border-l-2 border-primary pl-4 [overflow-wrap:anywhere]"
    >
      {message.parts.map((part, index) => {
        if (part.type === "text") {
          // A note the server added to a kept reply (see `replyNote`).
          const note = part.providerMetadata?.opentab?.note;
          if (note === "shortened" || note === "tooLong")
            return (
              <p key={index} className="text-xs text-on-surface-variant">
                {t(note)}
              </p>
            );
          return part.text ? (
            <AiMarkdown key={index} content={part.text} />
          ) : null;
        }
        if (isToolUIPart(part)) {
          return (
            <AiToolResult
              key={part.toolCallId}
              part={part}
              disabled={isBusy}
              onRespond={(id, approved) =>
                addToolApprovalResponse({ id, approved })
              }
            />
          );
        }
        return null;
      })}
    </div>
  );
}
