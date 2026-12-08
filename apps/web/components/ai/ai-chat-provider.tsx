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
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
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

// The server keeps the history. The browser sends the thread id and only the
// newest message: the question, or the assistant message with the answered
// approval.
const transport = new DefaultChatTransport({
  api: "/api/ai/chat",
  prepareSendMessagesRequest: ({ id, messages }) => ({
    body: { id, message: messages.at(-1) },
  }),
});

/** The message with every answered approval card open again. */
function reopenApprovals(message: UIMessage): UIMessage {
  return {
    ...message,
    parts: message.parts.map((part) =>
      isToolUIPart(part) && part.state === "approval-responded"
        ? ({
            ...part,
            state: "approval-requested",
            approval: { id: part.approval.id },
          } as unknown as typeof part)
        : part,
    ),
  };
}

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
  // Counts restores, so the input can tell a new one from one it has seen.
  const restoreCount = useRef(0);

  // The server refused the last message or approval. Show the stored thread
  // again and give typed text back; nothing is resent by itself.
  async function restoreFromServer(threadId: string) {
    const current = chatRef.current;
    const last = current?.messages.at(-1);
    const text =
      last?.role === "user"
        ? last.parts.map((p) => (p.type === "text" ? p.text : "")).join("")
        : "";
    // The text is back in the input before the thread has been read.
    if (text) setRestoredText({ text, n: ++restoreCount.current });
    const saved = await controls.loadMessages(threadId);
    if (current && saved) current.setMessages(saved);
    else if (current && last?.role === "user")
      current.setMessages(current.messages.slice(0, -1));
    else if (current && last?.role === "assistant")
      // Offline too: show the card as unanswered, so it can be answered again.
      current.setMessages([
        ...current.messages.slice(0, -1),
        reopenApprovals(last),
      ]);
  }

  const chat = useChat({
    id: active.id,
    messages: active.messages,
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: () => void controls.refreshThreads(),
    onError: (error) => {
      const last = chatRef.current?.messages.at(-1);
      // After a failed approval the card says "Answer sent", but the server
      // may not have taken it (429, 409, no network) or another tab answered.
      const approvalFailed =
        last?.role === "assistant" &&
        last.parts.some(
          (part) => isToolUIPart(part) && part.state === "approval-responded",
        );
      // The thread was deleted: there is no card left to answer.
      if (error.message === "Not Found") return;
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
