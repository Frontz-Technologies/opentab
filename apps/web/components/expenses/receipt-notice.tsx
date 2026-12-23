"use client";

import { Info, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import type { ReceiptNotice } from "@/lib/expenses/receipt-notice";

/** Says where the form differs from the amounts printed on the read document. It never blocks saving. */
export function ReceiptNoticeBox({
  notice,
  currencyCode,
  onDismissRefused,
}: {
  notice: ReceiptNotice;
  currencyCode: string;
  /** Closes the "not taken over" text: the user's own total is the form's. */
  onDismissRefused: () => void;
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
        {notice.totalMissing && <p>{t("receiptNoticeMissing")}</p>}
        {notice.totalRefused && (
          <p className="flex items-start justify-between gap-2">
            <span>
              {t("receiptNoticeRefused", { printed: notice.totalRefused })}
            </span>
            <button
              type="button"
              onClick={onDismissRefused}
              aria-label={t("receiptNoticeDismiss")}
              className="shrink-0 rounded p-0.5 text-on-surface-variant hover:text-on-surface"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
