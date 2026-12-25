import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { MoneyDisplay } from "@/components/ui/money-display";
import { Money } from "@/lib/books";
import type { SaleDetail } from "../sale-load";

const STATUS_KEYS: Record<string, string> = {
  draft: "statusDraft",
  issued: "statusPublished",
  void: "statusCancelled",
};

/** The credit notes against an invoice, with the totals; nothing when there are none. */
export function SaleCreditSection({ sale }: { sale: SaleDetail }) {
  const t = useTranslations("invoices");
  const tCn = useTranslations("creditNotes");
  const notes = sale.links.filter(
    (l) => l.type === "credits" && l.direction === "to",
  );
  if (notes.length === 0) return null;
  const cur = sale.currencyCode;
  const net = new Money(sale.totals.payableTotal).minus(sale.credited);
  const over = net.lt(0);
  const row = (label: string, amount: string) => (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className="font-mono">
        <MoneyDisplay amount={amount} currencyCode={cur} />
      </dd>
    </div>
  );

  return (
    <section
      aria-labelledby="invoice-credit-notes"
      className="bg-surface-container rounded-xl p-6 space-y-4"
    >
      <h3
        id="invoice-credit-notes"
        className="font-headline text-lg font-semibold text-on-surface"
      >
        {t("creditSectionTitle")}
      </h3>
      {over && (
        <p role="alert" className="flex items-start gap-2 text-sm text-error">
          <AlertTriangle className="h-4 w-4" />
          {t("creditOverWarning", { excess: net.neg().toFixed(2) })}
        </p>
      )}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-on-surface/10 text-left text-on-surface/60">
            <th className="py-2 font-label">{t("creditNumber")}</th>
            <th className="py-2 font-label">{t("creditDate")}</th>
            <th className="py-2 font-label">{t("creditStatus")}</th>
            <th className="py-2 text-right font-label">{t("creditAmount")}</th>
          </tr>
        </thead>
        <tbody>
          {notes.map((n) => (
            <tr key={n.documentId} className="border-b border-on-surface/5">
              <td className="py-2">
                <Link
                  href={`/credit-notes/${n.documentId}`}
                  className="font-mono text-on-surface hover:text-primary"
                >
                  {n.number ?? t("creditDraftNumber")}
                </Link>
              </td>
              <td className="py-2 text-on-surface/60">{n.issueDate}</td>
              <td className="py-2">
                <Badge variant="outline">
                  {tCn(STATUS_KEYS[n.status] ?? "statusDraft")}
                </Badge>
              </td>
              <td className="py-2 text-right font-mono">
                <MoneyDisplay
                  amount={n.amount ?? n.taxInclusiveTotal}
                  currencyCode={n.currencyCode}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="space-y-1 text-sm text-on-surface/60">
        {row(t("creditInvoiceTotal"), sale.totals.payableTotal)}
        {row(t("creditCredited"), sale.credited)}
        {row(t("creditNet"), net.lt(0) ? "0.00" : net.toFixed(2))}
        {row(t("creditOpenBalance"), sale.openBalance ?? "0.00")}
      </dl>
    </section>
  );
}
