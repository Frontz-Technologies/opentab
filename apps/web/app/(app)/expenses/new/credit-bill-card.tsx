"use client";

import { useTranslations } from "next-intl";
import { CARD } from "@/components/documents/sale-detail-parts";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { Combobox } from "@/components/ui/combobox";
import { formatMoney } from "@/lib/currency";

/** A booked bill a new supplier credit can lower. */
export interface CreditTarget {
  id: string;
  label: string;
  contactId: string | null;
  supplierName: string;
  supplierTaxId: string;
  currencyCode: string;
  categoryId: string | null;
  /** Payable total less the credits it has. */
  left: string;
}

/** Which bill the credit is for, and how much it can still take. */
export function CreditBillCard({
  bills,
  value,
  onPick,
}: {
  bills: CreditTarget[];
  value?: string;
  onPick: (bill: CreditTarget) => void;
}) {
  const t = useTranslations("expenses.creditForm");
  const numberFormat = useNumberFormat();
  const picked = bills.find((b) => b.id === value);
  return (
    <div className={`${CARD} space-y-2`}>
      <h2 className="font-headline text-lg font-semibold text-on-surface">
        {t("bill")}
      </h2>
      <Combobox
        options={bills.map((b) => ({ value: b.id, label: b.label }))}
        value={value}
        onChange={(id) => {
          const bill = bills.find((b) => b.id === id);
          if (bill) onPick(bill);
        }}
        placeholder={t("chooseBill")}
        searchPlaceholder={t("searchBill")}
        emptyText={t("noBills")}
      />
      <p className="text-xs text-on-surface-variant">
        {picked
          ? t("left", {
              amount: formatMoney(Number(picked.left), picked.currencyCode, {
                numberFormat,
              }),
            })
          : t("withoutBill")}
      </p>
    </div>
  );
}
