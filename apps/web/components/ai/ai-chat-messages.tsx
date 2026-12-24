"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { MessagesSquare } from "lucide-react";
import { AiMessage, hasVisibleContent } from "@/components/ai/ai-message";
import { useAiChat } from "@/components/ai/ai-chat-provider";
import {
  AI_BUDGET_EXCEEDED_TEXT,
  AI_CONFIG_TEXT,
  AI_DEMO_UNAVAILABLE_TEXT,
  AI_STREAM_FAILURE_TEXT,
  notSetUpState,
} from "@/lib/ai-shared";

const ERROR_KEYS: Record<string, string> = {
  thread_full: "threads.threadFull",
  message_too_long: "threads.messageTooLong",
  Conflict: "threads.conflict",
  "Not Found": "threads.threadNotFound",
  [AI_BUDGET_EXCEEDED_TEXT]: "budgetExceeded",
  [AI_DEMO_UNAVAILABLE_TEXT]: "demoUnavailable",
  [AI_CONFIG_TEXT]: "configError",
  [AI_STREAM_FAILURE_TEXT]: "streamError",
};

/** The `ai` message key for what the route or the stream answered. */
function errorKey(message: string): string {
  if (/rate limit/i.test(message)) return "rateLimited";
  return ERROR_KEYS[message] ?? "requestFailed";
}

export function AiChatMessages() {
  const t = useTranslations("ai");
  const { messages, status, error, failed, activeThreadId } = useAiChat();
  const endRef = useRef<HTMLDivElement>(null);

  // A restored or picked thread opens at its newest message, where a card
  // that waits for an answer is. A new message or an error comes into view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [activeThreadId, messages.length, error, failed]);

  if (messages.length === 0 && !error && !failed) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 py-8 text-center">
        <div className="max-w-xs space-y-3">
          <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <MessagesSquare className="h-6 w-6" />
          </div>
          <p className="text-sm font-medium text-on-surface">
            {t("emptyTitle")}
          </p>
          <p className="text-xs text-on-surface/60">{t("emptyDescription")}</p>
        </div>
      </div>
    );
  }

  const isBusy = status === "submitted" || status === "streaming";
  const last = messages[messages.length - 1];
  const showWorking =
    isBusy && (last?.role !== "assistant" || !hasVisibleContent(last));

  let errorText: string | null = failed ? t("threads.loadFailed") : null;
  // The setup card in place of the question box says it.
  if (error && !notSetUpState(error.message)) {
    errorText = t(errorKey(error.message));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4">
      {messages.map((message) => (
        <AiMessage key={message.id} message={message} />
      ))}
      {showWorking ? (
        <div className="max-w-[92%] border-l-2 border-primary pl-4 text-sm text-on-surface/60">
          {t("streaming")}
        </div>
      ) : null}
      {errorText ? (
        <div
          role="alert"
          className="rounded-2xl border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {errorText}
        </div>
      ) : null}
      <div ref={endRef} />
    </div>
  );
}
