"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useSaleRun } from "../../documents/sale-run";
import { updateBill } from "../bill-actions";
import { purchaseErrorKey } from "@/lib/invoicing/client";

/**
 * A receipt that shows no proof of payment leaves its expense unpaid: one click
 * pays it on the date of the document. Never answered by itself.
 */
export function PaidQuestion({
  id,
  version,
  date,
  day,
  quote,
}: {
  id: string;
  version: string;
  date: string;
  /** The date as the reader writes it. */
  day: string;
  quote: string | null;
}) {
  const t = useTranslations("expenses.proof");
  const { run, pending } = useSaleRun(purchaseErrorKey);
  return (
    <div
      data-testid="paid-question"
      className="flex flex-col gap-3 rounded-xl bg-surface-container p-6 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="text-sm font-medium text-on-surface">
          {t("ask", { date: day })}
        </p>
        {quote && (
          <p className="text-xs text-on-surface/60">{t("quote", { quote })}</p>
        )}
      </div>
      <Button
        type="button"
        size="sm"
        className="h-auto whitespace-normal"
        disabled={pending}
        onClick={() => run(() => updateBill({ id, version, paidOn: date }))}
      >
        {t("askYes")}
      </Button>
    </div>
  );
}
