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
import { DefaultChatTransport, type UIMessage } from "ai";
import { useAiChatStore } from "@/hooks/use-ai-chat-store";
import { useAiThreads, type AiThreadControls } from "@/hooks/use-ai-threads";

type AiChat = UseChatHelpers<UIMessage> &
  AiThreadControls & {
    /** Text of a message the server did not take; the input shows it again. */
    restoredText: { text: string; n: number } | null;
    /** Called once the input has taken `restoredText`. */
    clearRestoredText: () => void;
  };

const AiChatContext = createContext<AiChat | null>(null);

// Server keeps history; browser sends only the thread id and the new question.
const transport = new DefaultChatTransport({
  api: "/api/ai/chat",
  prepareSendMessagesRequest: ({ id, messages }) => ({
    body: { id, message: messages.at(-1) },
  }),
});

/**
 * Holds the useChat instance of the active thread above the sheet, so closing
 * it keeps the conversation and any running stream.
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
  // Counts restores, so the input can tell a new one from one it has seen.
  const restoreCount = useRef(0);

  // The server refused the last message. Show the stored thread
  // again and give typed text back; nothing is resent by itself.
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
    if (text) setRestoredText({ text, n: ++restoreCount.current });
  }

  const chat = useChat({
    id: active.id,
    messages: active.messages,
    transport,
    onFinish: () => void controls.refreshThreads(),
    onError: (error) => {
      if (error.message === "Conflict" || error.message === "message_too_long")
        void restoreFromServer(active.id);
    },
  });
  useEffect(() => {
    chatRef.current = chat;
  });

  return (
    <AiChatContext.Provider
      value={{
        ...chat,
        ...controls,
        restoredText,
        clearRestoredText: () => setRestoredText(null),
      }}
    >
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
