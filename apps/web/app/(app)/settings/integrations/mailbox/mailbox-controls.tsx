"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { capabilityReason } from "@/components/forms/capability-error";
import type { CapabilityResult } from "@/lib/capabilities";
import {
  readMailboxNow,
  rereadMailboxFolder,
  setMailboxEnabled,
} from "./control-actions";

/** Read now, Re-read the folder, Pause or Resume. */
export function MailboxControls({ enabled }: { enabled: boolean }) {
  const t = useTranslations("settings.mailbox.controls");
  const tCommon = useTranslations("common");
  const [pending, startTransition] = useTransition();

  function run(call: () => Promise<CapabilityResult<unknown>>, done: string) {
    startTransition(async () => {
      try {
        const result = await call();
        if (result.ok) toast.success(done);
        else if (result.error.code === "forbidden")
          toast.error(tCommon("noPermission"));
        else
          toast.error(
            t(`errors.${capabilityReason(result.error) ?? "unknown"}`),
          );
      } catch {
        toast.error(t("errors.unavailable"));
      }
    });
  }

  return (
    <section className="space-y-3 rounded-2xl bg-surface-container-low p-6">
      <h2 className="text-base font-semibold">{t("title")}</h2>
      <p className="text-sm text-on-surface-variant">{t("rereadHelp")}</p>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          disabled={pending || !enabled}
          onClick={() => run(readMailboxNow, t("readNowDone"))}
        >
          {t("readNow")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending || !enabled}
          onClick={() => run(rereadMailboxFolder, t("rereadDone"))}
        >
          {t("reread")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() =>
            run(
              () => setMailboxEnabled(!enabled),
              enabled ? t("pausedDone") : t("resumedDone"),
            )
          }
        >
          {enabled ? t("pause") : t("resume")}
        </Button>
      </div>
    </section>
  );
}
