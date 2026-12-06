"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useChat, type UseChatHelpers } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
import { useAiChatStore } from "@/hooks/use-ai-chat-store";
import { useAiThreads, type AiThreadControls } from "@/hooks/use-ai-threads";

type AiChat = UseChatHelpers<UIMessage> & AiThreadControls;

const AiChatContext = createContext<AiChat | null>(null);

// The server keeps the history. The browser sends the thread id and only the
// newest message: the question, or the assistant message with the answered
// approval.
const transport = new DefaultChatTransport({
  api: "/api/ai/chat",
  prepareSendMessagesRequest: ({ id, messages }) => ({
    body: { id, message: messages.at(-1) },
  }),
});

/**
 * Holds the `useChat` instance of the active thread. It lives above the
 * sheet, so closing the sheet keeps the conversation and any running stream.
 * Switching thread gives `useChat` a new id, which starts a new chat object
 * with the saved messages of that thread.
 */
export function AiChatProvider({ children }: { children: ReactNode }) {
  const isOpen = useAiChatStore((state) => state.isOpen);
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (isOpen) setOpened(true);
  }, [isOpen]);
  const { active, controls } = useAiThreads(opened);

  const chat = useChat({
    id: active.id,
    messages: active.messages,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: () => void controls.refreshThreads(),
  });

  return (
    <AiChatContext.Provider value={{ ...chat, ...controls }}>
      {children}
    </AiChatContext.Provider>
  );
}

export function useAiChat(): AiChat {
  const chat = useContext(AiChatContext);
  if (!chat) {
    throw new Error("useAiChat must be used inside AiChatProvider");
  }
  return chat;
}
