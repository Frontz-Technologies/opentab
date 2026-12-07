"use client";

import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/currency";

interface SavedAmountsProps {
  subtotal: string;
  tax: string;
  total: string;
  currencyCode: string;
  onEnterItems: () => void;
}

/**
 * The amounts of an expense that has no line items (an imported one), shown
 * read-only. A save from here leaves them as they are.
 */
export function SavedAmounts(props: SavedAmountsProps) {
  const t = useTranslations("expenses");
  const locale = useLocale();
  const rows = [
    ["subtotal", props.subtotal],
    ["taxAmount", props.tax],
    ["total", props.total],
  ] as const;

  return (
    <div className="bg-surface-container rounded-xl p-6 space-y-4">
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("savedAmounts")}
      </h2>
      <p className="text-sm text-on-surface-variant">{t("savedAmountsHint")}</p>
      <dl
        className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm max-w-xs"
        data-testid="saved-amounts"
      >
        {rows.map(([key, amount]) => (
          <div key={key} className="contents">
            <dt className="text-on-surface-variant">{t(key)}</dt>
            <dd className="text-right tabular-nums text-on-surface">
              {formatMoney(amount, props.currencyCode, locale)}
            </dd>
          </div>
        ))}
      </dl>
      <Button type="button" variant="outline" onClick={props.onEnterItems}>
        {t("enterLineItems")}
      </Button>
    </div>
  );
}
