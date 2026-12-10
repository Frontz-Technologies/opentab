"use client";

import { useTranslations } from "next-intl";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAiChatStore } from "@/hooks/use-ai-chat-store";

/** Opens the chat with `question` in the input. It is not sent. */
export function AskAboutThis({ question }: { question: string }) {
  const t = useTranslations("dashboard.widgets");
  const openWith = useAiChatStore((s) => s.openWith);
  // The chat button hides itself when the feature is off; so does this one.
  // Literal name: Next inlines NEXT_PUBLIC_* only for literal reads.
  if (process.env.NEXT_PUBLIC_FEATURE_AI_CHAT !== "on") return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={() => openWith(question)}
    >
      <MessageSquare />
      {t("ask")}
    </Button>
  );
}
