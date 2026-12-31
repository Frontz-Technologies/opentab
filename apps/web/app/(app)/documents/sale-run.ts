"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useRefusal } from "@/components/forms/use-refusal";
import type { CapabilityResult } from "@/lib/capabilities";
import type { saleErrorKey } from "@/lib/invoicing/client";

/**
 * Runs one button of a document. A refusal and a lost answer reload the page:
 * another tab may have changed it. `changed` then closes what was asked about
 * the old state, unless the dialog can solve the refusal itself. An expense
 * passes `purchaseErrorKey` for its own words.
 */
export function useSaleRun(keyOf?: typeof saleErrorKey) {
  const t = useTranslations("saleErrors");
  const refusal = useRefusal(keyOf);
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = <T>(
    act: () => Promise<CapabilityResult<T>>,
    done?: (data: T) => void,
    changed?: () => void,
  ) =>
    start(async () => {
      let result: CapabilityResult<T>;
      try {
        result = await act();
      } catch {
        // It may have been done: the answer is what got lost.
        toast.error(t("outcomeUnknown"));
        router.refresh();
        return;
      }
      if (result.ok) done?.(result.data);
      else {
        const { key, text } = refusal(result.error);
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
