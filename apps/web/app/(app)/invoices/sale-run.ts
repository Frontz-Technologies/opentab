"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { SaleResult } from "./sale-actions";

/** Runs one sale action: the refusal is shown in words, a lost answer reloads the page. */
export function useSaleRun() {
  const t = useTranslations("saleErrors");
  const tForm = useTranslations("saleForm");
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (act: () => Promise<SaleResult>, done?: () => void) =>
    start(async () => {
      let result: SaleResult;
      try {
        result = await act();
      } catch {
        toast.error(t("generic"));
        router.refresh();
        return;
      }
      if (result.ok) done?.();
      else {
        const message = t(result.key, {
          amount: result.amount ?? "",
          start: result.start ?? "",
          end: result.end ?? "",
        });
        toast.error(
          result.line !== undefined
            ? tForm("onLine", { line: result.line, message })
            : message,
        );
      }
    });
  return { run, pending };
}
