"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { isToolUIPart } from "ai";
import { Send, Square } from "lucide-react";
import { useAiChat } from "@/components/ai/ai-chat-provider";
import { useAiChatStore } from "@/hooks/use-ai-chat-store";
import { hasVisibleText } from "@/lib/visible-text";

/** Lets the thread picker give the input focus back when its dialog closes. */
export const AI_CHAT_INPUT_ID = "ai-chat-input";

export function AiChatInput() {
  const t = useTranslations("ai");
  const [value, setValue] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const {
    sendMessage,
    status,
    stop,
    clearError,
    messages,
    ready,
    restoredText,
    clearRestoredText,
    focusRequest,
  } = useAiChat();
  const isStreaming = status === "submitted" || status === "streaming";
  // A new message while an approval card is open would leave that tool call
  // unanswered in the history the server receives.
  const awaitsApproval = messages
    .at(-1)
    ?.parts.some(
      (part) => isToolUIPart(part) && part.state === "approval-requested",
    );
  // Until the saved thread is looked up, a message would go to the wrong one.
  const isBusy = isStreaming || Boolean(awaitsApproval) || !ready;

  // A message the server did not take comes back, unless the user already
  // typed something new.
  // It is taken once, so reopening the panel does not bring it back.
  const [restoredSeen, setRestoredSeen] = useState(0);
  if (restoredText && restoredText.n !== restoredSeen) {
    setRestoredSeen(restoredText.n);
    setValue((current) => current || restoredText.text);
  }
  useEffect(() => {
    if (restoredText) clearRestoredText();
  }, [restoredText, clearRestoredText]);

  // A question sent here from a dashboard widget replaces what is typed. It
  // waits in the store until the input exists, so a closed panel still gets it.
  const draft = useAiChatStore((s) => s.draft);
  const clearDraft = useAiChatStore((s) => s.clearDraft);
  const [draftSeen, setDraftSeen] = useState(0);
  if (draft && draft.n !== draftSeen) {
    setDraftSeen(draft.n);
    setValue(draft.text);
  }
  useEffect(() => {
    if (!draft) return;
    clearDraft();
    textarea.current?.focus();
  }, [draft, clearDraft]);

  // After picking a thread from the history menu, typing continues here.
  useEffect(() => {
    if (focusRequest > 0) textarea.current?.focus();
  }, [focusRequest]);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!hasVisibleText(trimmed) || isBusy) return;

    void sendMessage({ text: trimmed });
    setValue("");
  }

  return (
    <form onSubmit={handleSubmit} className="border-t border-on-surface/10 p-4">
      <div className="flex items-end gap-3 rounded-2xl bg-surface-container-high p-3">
        <textarea
          id={AI_CHAT_INPUT_ID}
          ref={textarea}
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
        {isStreaming ? (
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
            disabled={isBusy}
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
