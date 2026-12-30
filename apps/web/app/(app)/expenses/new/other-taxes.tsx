"use client";

import { useTranslations } from "next-intl";
import { MoneyDisplay } from "@/components/ui/money-display";
import type { otherTaxFigures } from "@/lib/invoicing/bill-form-input";

/** Under the lines: the taxes beside VAT, and what they leave to pay. */
export function OtherTaxes({
  figures,
  currencyCode,
}: {
  figures: NonNullable<ReturnType<typeof otherTaxFigures>>;
  currencyCode: string;
}) {
  const t = useTranslations("expenses");
  const rows = [
    ["withheldTax", figures.withheld],
    ["feesAndOtherTaxes", figures.fees],
    ["payableTotal", figures.payable],
  ] as const;
  return (
    <dl
      data-testid="other-taxes"
      className="mt-3 flex flex-col items-end gap-1 text-sm text-on-surface"
    >
      {rows
        .filter(([key, value]) => key === "payableTotal" || Number(value) !== 0)
        .map(([key, value]) => (
          <div key={key} className="flex gap-3">
            <dt className="text-on-surface/60">{t(key)}</dt>
            <dd>
              <MoneyDisplay amount={value} currencyCode={currencyCode} />
            </dd>
          </div>
        ))}
    </dl>
  );
}
