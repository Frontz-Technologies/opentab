"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Send, Square } from "lucide-react";
import { useAiChat } from "@/components/ai/ai-chat-provider";

export function AiChatInput() {
  const t = useTranslations("ai");
  const [value, setValue] = useState("");
  const { sendMessage, status, stop, clearError } = useAiChat();
  const isBusy = status === "submitted" || status === "streaming";

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || isBusy) return;

    void sendMessage({ text: trimmed });
    setValue("");
  }

  return (
    <form onSubmit={handleSubmit} className="border-t border-on-surface/10 p-4">
      <div className="flex items-end gap-3 rounded-2xl bg-surface-container-high p-3">
        <textarea
          value={value}
          onChange={(e) => {
            if (status === "error") clearError();
            setValue(e.target.value);
          }}
          rows={3}
          placeholder={t("inputPlaceholder")}
          disabled={isBusy}
          className="min-h-[72px] flex-1 resize-none bg-transparent text-sm text-on-surface outline-none placeholder:text-on-surface/40"
        />
        {isBusy ? (
          <button
            type="button"
            onClick={() => void stop()}
            className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
            aria-label={t("stop")}
          >
            <Square className="h-[18px] w-[18px]" />
          </button>
        ) : (
          <button
            type="submit"
            className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
            aria-label={t("send")}
          >
            <Send className="h-[18px] w-[18px]" />
          </button>
        )}
      </div>
    </form>
  );
}
