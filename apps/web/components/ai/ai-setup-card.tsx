"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import type { AiSetupState } from "@/lib/ai-shared";

const BODY_KEY = {
  off: "bodyOff",
  no_key: "bodyNoKey",
  no_model: "bodyNoModel",
} as const;

/** Stands in for the question box until the assistant has a provider. */
export function AiSetupCard({
  state,
  canManage,
  demo = false,
}: {
  state: Exclude<AiSetupState, "ready">;
  canManage: boolean;
  /** The shared demo account cannot change settings, so it gets no way there. */
  demo?: boolean;
}) {
  const t = useTranslations("ai.setup");
  const tAi = useTranslations("ai");

  return (
    <div
      role="status"
      className="m-4 space-y-3 rounded-2xl border border-on-surface/10 bg-surface-container-high/60 p-4"
    >
      <div className="flex items-center gap-2 text-sm font-medium text-on-surface">
        <KeyRound className="h-4 w-4 text-primary" />
        {t("title")}
      </div>
      {demo ? (
        <p className="text-xs text-on-surface/70">{tAi("demoUnavailable")}</p>
      ) : canManage ? (
        <>
          <p className="text-xs text-on-surface/70">{t(BODY_KEY[state])}</p>
          <Link
            href="/settings/integrations/ai"
            className={buttonVariants({ size: "sm" })}
          >
            {t("openSettings")}
          </Link>
        </>
      ) : (
        <p className="text-xs text-on-surface/70">{t("askOwner")}</p>
      )}
    </div>
  );
}
