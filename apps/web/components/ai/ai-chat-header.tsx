"use client";

import { useTranslations } from "next-intl";
import { Bot } from "lucide-react";
import { useAiChat } from "@/components/ai/ai-chat-provider";
import { AiThreadPicker } from "@/components/ai/ai-thread-picker";

export function AiChatHeader() {
  const t = useTranslations("ai");
  const {
    status,
    threads,
    activeThreadId,
    ready,
    selectThread,
    startNewChat,
    removeThread,
  } = useAiChat();
  const isStreaming = status === "submitted" || status === "streaming";

  return (
    <div className="border-b border-on-surface/10 px-5 py-4">
      <div className="flex items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Bot className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="font-headline text-base font-semibold text-on-surface">
            {t("title")}
          </h2>
          <p className="text-xs text-on-surface/60">
            {isStreaming ? t("streaming") : t("subtitle")}
          </p>
        </div>
        <AiThreadPicker
          threads={threads}
          activeId={activeThreadId}
          onSelect={(id) => void selectThread(id)}
          onNew={startNewChat}
          onDelete={(id) => void removeThread(id)}
          disabled={isStreaming || !ready}
        />
      </div>
    </div>
  );
}
