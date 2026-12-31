"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useRefusal, type KeyRefusal } from "@/components/forms/use-refusal";
import type { CapabilityResult } from "@/lib/capabilities";

/** What a button's action answers: a capability result, or a key from an action that still words its own. */
type Answer<T> = CapabilityResult<T> | KeyRefusal | { ok: true };

/**
 * Runs one button of a document. A refusal is shown in words. A refusal and a
 * lost answer both reload the page: another tab may have changed the document.
 * `changed` then closes what was asked about the old state: after every
 * refusal that the dialog cannot solve itself.
 */
export function useSaleRun() {
  const t = useTranslations("saleErrors");
  const refusal = useRefusal();
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = <T>(
    act: () => Promise<Answer<T>>,
    done?: (data: T) => void,
    changed?: () => void,
  ) =>
    start(async () => {
      let result: Answer<T>;
      try {
        result = await act();
      } catch {
        toast.error(t("generic"));
        router.refresh();
        return;
      }
      if (result.ok) done?.(("data" in result ? result.data : undefined) as T);
      else {
        const { key, text } = refusal(
          "error" in result ? result.error : result,
        );
        toast.error(
          key === "changedElsewhere" ? t("changedElsewhereShown") : text,
        );
        router.refresh();
        // Only a refused text can be typed again in the dialog.
        if (key !== "textInvalid") changed?.();
      }
    });
  return { run, pending };
}
