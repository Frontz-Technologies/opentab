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

const TH = "text-left px-2 py-2 font-label text-sm text-on-surface/60";

/** The credit notes against an invoice, with the totals; nothing when there are none. Same layout as the old section, so a phone stacks the rows. */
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
  // The amount is a component (it reads the user's number format): the text is cut where it goes.
  const [before, after] = t("creditOverWarning", { excess: "\u0000" }).split(
    "\u0000",
  );
  const row = (label: string, amount: string, strong = false) => (
    <div
      className={
        strong
          ? "flex justify-between text-on-surface font-semibold border-t border-on-surface/10 pt-1"
          : "flex justify-between text-on-surface/60"
      }
    >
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
        <div
          role="alert"
          className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning flex items-start gap-2"
        >
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {before}
            <MoneyDisplay amount={net.neg().toFixed(2)} currencyCode={cur} />
            {after}
          </span>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="block w-full sm:table">
          <thead className="hidden sm:table-header-group">
            <tr className="border-b border-on-surface/10">
              <th className={TH}>{t("creditNumber")}</th>
              <th className={TH}>{t("creditDate")}</th>
              <th className={TH}>{t("creditStatus")}</th>
              <th className={`${TH} text-right`}>{t("creditAmount")}</th>
            </tr>
          </thead>
          <tbody className="block sm:table-row-group">
            {notes.map((n) => (
              <tr
                key={n.documentId}
                className="grid grid-cols-2 items-center gap-y-1 border-b border-on-surface/5 py-2 sm:table-row sm:py-0"
              >
                <td className="order-1 sm:order-none px-2 sm:py-3 text-sm">
                  <Link
                    href={`/credit-notes/${n.documentId}`}
                    className="text-primary hover:underline font-mono"
                  >
                    {n.number ?? t("creditDraftNumber")}
                  </Link>
                </td>
                <td className="order-3 px-2 sm:order-none sm:py-3 text-sm text-on-surface whitespace-nowrap">
                  {n.issueDate}
                </td>
                <td className="order-2 sm:order-none justify-self-end px-2 sm:py-3">
                  <Badge variant="outline">
                    {tCn(STATUS_KEYS[n.status] ?? "statusDraft")}
                  </Badge>
                </td>
                <td className="order-4 px-2 sm:order-none sm:py-3 text-right text-sm font-mono text-on-surface">
                  {n.amount === null ? (
                    <span className="text-on-surface/60">
                      {t("creditAmountUnknownRow")}
                    </span>
                  ) : (
                    <MoneyDisplay
                      amount={n.amount}
                      currencyCode={n.currencyCode}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto w-full sm:w-64 space-y-1 text-sm">
        {row(t("creditInvoiceTotal"), sale.totals.payableTotal)}
        {row(t("creditCredited"), sale.credited)}
        {row(t("creditNet"), net.lt(0) ? "0.00" : net.toFixed(2))}
        {row(t("creditOpenBalance"), sale.openBalance ?? "0.00", true)}
      </dl>
    </section>
  );
}
