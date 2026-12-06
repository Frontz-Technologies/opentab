"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useChat, type UseChatHelpers } from "@ai-sdk/react";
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
  const [transport] = useState(
    () => new DefaultChatTransport({ api: "/api/ai/chat" }),
  );
  const chat = useChat({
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
