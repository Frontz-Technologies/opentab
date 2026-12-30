import Link from "next/link";
import { useTranslations } from "next-intl";
import { MoneyDisplay } from "@/components/ui/money-display";
import { CARD } from "@/components/documents/sale-detail-parts";
import type { SaleDetail } from "../../invoices/sale-load";

/** The reason word to its text key; a word not here is shown as stored. */
const REASON_KEYS: Record<string, string> = {
  return: "reasonReturn",
  correction: "reasonCorrection",
  discount: "reasonDiscount",
  other: "reasonOther",
};

/** What a credit note came from: the invoices it credits, the reason and the note. Nothing when there is none of it. */
export function CreditSource({ sale }: { sale: SaleDetail }) {
  const t = useTranslations("invoices");
  const tCn = useTranslations("creditNotes");
  const credits = sale.links.filter(
    (l) => l.type === "credits" && l.direction === "from",
  );
  if (credits.length === 0 && !sale.reason && !sale.reasonNote) return null;

  return (
    <div className={`${CARD} space-y-4`}>
      {credits.length > 0 && (
        <div>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {tCn("creditsInvoice")}
          </h3>
          {credits.map((link) => (
            <div
              key={link.documentId}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <Link
                href={`/invoices/${link.documentId}`}
                className="text-primary hover:underline font-mono"
              >
                {link.number ?? t("creditDraftNumber")}
              </Link>
              {link.amount === null ? (
                <span className="text-on-surface/60">
                  {t("creditAmountUnknownRow")}
                </span>
              ) : (
                <MoneyDisplay
                  amount={link.amount}
                  currencyCode={link.currencyCode}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {sale.reason && (
        <div>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {tCn("reason")}
          </h3>
          <p className="text-on-surface text-sm">
            {REASON_KEYS[sale.reason]
              ? tCn(REASON_KEYS[sale.reason])
              : sale.reason}
          </p>
        </div>
      )}
      {sale.reasonNote && (
        <div>
          <h3 className="font-label text-sm text-on-surface/60 mb-1">
            {tCn("reasonNote")}
          </h3>
          <p className="text-on-surface text-sm whitespace-pre-wrap">
            {sale.reasonNote}
          </p>
        </div>
      )}
    </div>
  );
}
