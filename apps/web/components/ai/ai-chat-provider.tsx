"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useChat, type UseChatHelpers } from "@ai-sdk/react";
import { randomUUID } from "@/lib/random-uuid";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";

type AiChat = UseChatHelpers<UIMessage>;

const AiChatContext = createContext<AiChat | null>(null);

/**
 * Holds the one `useChat` instance for the assistant. It lives above the
 * sheet, so closing the sheet keeps the conversation and any running stream.
 */
export function AiChatProvider({ children }: { children: ReactNode }) {
  // The server keeps the history: it gets the thread id and the newest
  // message only.
  const [transport] = useState(
    () =>
      new DefaultChatTransport({
        api: "/api/ai/chat",
        prepareSendMessagesRequest: ({ id, messages }) => ({
          body: { id, message: messages.at(-1) },
        }),
      }),
  );
  const [threadId] = useState(() => randomUUID());
  const chat = useChat({
    id: threadId,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });

  return (
    <AiChatContext.Provider value={chat}>{children}</AiChatContext.Provider>
  );
}

export function useAiChat(): AiChat {
  const chat = useContext(AiChatContext);
  if (!chat) {
    throw new Error("useAiChat must be used inside AiChatProvider");
  }
  return chat;
}
