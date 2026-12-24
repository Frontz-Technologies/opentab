"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAiChatStore } from "@/hooks/use-ai-chat-store";
import { AiChatProvider } from "@/components/ai/ai-chat-provider";
import { AiChatHeader } from "@/components/ai/ai-chat-header";
import { AiChatMessages } from "@/components/ai/ai-chat-messages";
import { AiChatInput, AI_CHAT_INPUT_ID } from "@/components/ai/ai-chat-input";
import { AiSetupCard } from "@/components/ai/ai-setup-card";
import { useAiChat } from "@/components/ai/ai-chat-provider";
import { notSetUpState, type AiSetupState } from "@/lib/ai-shared";
import { cn } from "@/lib/utils";

/** Question box, or the setup card while the assistant has no provider. */
export function AiChatFooter({
  setup,
  canManage,
}: {
  setup: AiSetupState;
  canManage: boolean;
}) {
  const { error, clearError } = useAiChat();
  const refused = error ? notSetUpState(error.message) : null;

  // Once the settings are saved the layout sends "ready" again: the refusal
  // from before must not keep the card up.
  const previous = useRef(setup);
  useEffect(() => {
    if (previous.current !== "ready" && setup === "ready") clearError();
    previous.current = setup;
  }, [setup, clearError]);

  const state = setup === "ready" ? refused : setup;
  return state ? (
    <AiSetupCard state={state} canManage={canManage} />
  ) : (
    <AiChatInput />
  );
}

export function AiChatPanel({
  setup,
  canManage,
}: {
  setup: AiSetupState;
  canManage: boolean;
}) {
  const t = useTranslations("ai");
  const isOpen = useAiChatStore((state) => state.isOpen);
  const close = useAiChatStore((state) => state.close);
  const isMobile = useIsMobile();

  return (
    <AiChatProvider>
      <Sheet
        open={isOpen}
        onOpenChange={(open) => (!open ? close() : undefined)}
        // Once the panel has opened, the cursor goes in the question box.
        onOpenChangeComplete={(open) => {
          if (open) document.getElementById(AI_CHAT_INPUT_ID)?.focus();
        }}
      >
        <SheetContent
          side={isMobile ? "bottom" : "right"}
          className={cn(
            "border-on-surface/10 bg-surface-container/90 p-0 backdrop-blur-[24px]",
            isMobile
              ? "rounded-t-2xl border-t data-[side=bottom]:h-[80dvh] data-[side=bottom]:max-h-dvh"
              : "w-full border-l sm:max-w-[420px]",
          )}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t("title")}</SheetTitle>
          </SheetHeader>
          <div className="flex h-full min-h-0 flex-col">
            <AiChatHeader />
            <AiChatMessages />
            <AiChatFooter setup={setup} canManage={canManage} />
          </div>
        </SheetContent>
      </Sheet>
    </AiChatProvider>
  );
}
