"use client";

import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import type { ReceiptNotice } from "@/lib/expenses/receipt-notice";

/** Says where the form differs from the amounts printed on the read document. It never blocks saving. */
export function ReceiptNoticeBox({
  notice,
  currencyCode,
}: {
  notice: ReceiptNotice;
  currencyCode: string;
}) {
  const t = useTranslations("expenses");
  const money = (amount: string) => formatMoney(Number(amount), currencyCode);
  return (
    <div
      role="status"
      data-testid="receipt-notice"
      className="mb-4 flex items-start gap-3 rounded-lg bg-surface-container-high px-4 py-3"
    >
      <Info
        aria-hidden="true"
        className="h-5 w-5 shrink-0 text-on-surface-variant"
      />
      <div className="space-y-1 text-sm text-on-surface">
        {notice.total && (
          <p>
            {t("receiptNoticeTotal", {
              form: money(notice.total.form),
              printed: money(notice.total.printed),
            })}
          </p>
        )}
        {notice.vat && (
          <p>
            {t("receiptNoticeVat", {
              form: money(notice.vat.form),
              printed: money(notice.vat.printed),
            })}
          </p>
        )}
        {notice.totalRefused && (
          <p>{t("receiptNoticeRefused", { printed: notice.totalRefused })}</p>
        )}
      </div>
    </div>
  );
}
