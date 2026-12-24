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
} from "@/lib/ai-shared";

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
  if (error) {
    if (/rate limit/i.test(error.message)) errorText = t("rateLimited");
    else if (error.message === "thread_full")
      errorText = t("threads.threadFull");
    else if (error.message === "message_too_long")
      errorText = t("threads.messageTooLong");
    else if (error.message === "Conflict") errorText = t("threads.conflict");
    else if (error.message === "Not Found")
      errorText = t("threads.threadNotFound");
    else if (error.message === AI_BUDGET_EXCEEDED_TEXT)
      errorText = t("budgetExceeded");
    else if (error.message === AI_DEMO_UNAVAILABLE_TEXT)
      errorText = t("demoUnavailable");
    else if (error.message === AI_CONFIG_TEXT) errorText = t("configError");
    else if (error.message === AI_STREAM_FAILURE_TEXT)
      errorText = t("streamError");
    else errorText = t("requestFailed");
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
