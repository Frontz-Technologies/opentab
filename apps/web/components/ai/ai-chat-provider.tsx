"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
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

type AiChat = UseChatHelpers<UIMessage> &
  AiThreadControls & {
    /** Text of a message the server did not take; the input shows it again. */
    restoredText: { text: string; n: number } | null;
  };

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
  // Nothing is read from the server until the panel is opened once.
  const { active, controls } = useAiThreads(isOpen);

  const [restoredText, setRestoredText] = useState<{
    text: string;
    n: number;
  } | null>(null);
  const chatRef = useRef<UseChatHelpers<UIMessage> | null>(null);

  // The server did not take the last message: another tab changed the thread
  // first (409), or the text was too long. Show the stored thread and give
  // the typed text back. Nothing is sent again by itself.
  async function restoreFromServer(threadId: string) {
    const current = chatRef.current;
    const last = current?.messages.at(-1);
    const text =
      last?.role === "user"
        ? last.parts.map((p) => (p.type === "text" ? p.text : "")).join("")
        : "";
    const saved = await controls.loadMessages(threadId);
    if (current && saved) current.setMessages(saved);
    else if (current && last?.role === "user")
      current.setMessages(current.messages.slice(0, -1));
    if (text) setRestoredText((prev) => ({ text, n: (prev?.n ?? 0) + 1 }));
  }

  const chat = useChat({
    id: active.id,
    messages: active.messages,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: () => void controls.refreshThreads(),
    onError: (error) => {
      const last = chatRef.current?.messages.at(-1);
      // A failed approval (429, 409, no network, answered in another tab)
      // leaves the card marked as answered while the server still waits.
      const approvalFailed =
        last?.role === "assistant" &&
        last.parts.some(
          (part) => "state" in part && part.state === "approval-responded",
        );
      if (
        error.message === "Conflict" ||
        error.message === "message_too_long" ||
        approvalFailed
      )
        void restoreFromServer(active.id);
    },
  });
  useEffect(() => {
    chatRef.current = chat;
  });

  return (
    <AiChatContext.Provider value={{ ...chat, ...controls, restoredText }}>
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
