"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import type { SaleResult } from "@/app/(app)/invoices/sale-actions";

/**
 * Runs one sale action. A refusal is shown in words. A refusal and a lost
 * answer both reload the page: another tab may have changed the document.
 */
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
        const message = t(result.key, { amount: result.amount ?? "" });
        toast.error(
          result.line !== undefined
            ? tForm("onLine", { line: result.line, message })
            : message,
        );
        router.refresh();
      }
    });
  return { run, pending };
}
