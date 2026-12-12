import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { CREDIT_NOTE_STATUS } from "@opentab/db/schema";
import { Badge } from "@/components/ui/badge";
import { formatMoney, type FormatMoneyOptions } from "@/lib/currency";
import type { InvoiceCredit } from "@/lib/invoicing";

export interface CreditNoteRow {
  id: string;
  creditNoteNumber: string | null;
  issueDate: string;
  status: number;
  total: string;
  currencyCode: string;
}

const statusColors: Record<number, string> = {
  [CREDIT_NOTE_STATUS.DRAFT]:
    "bg-surface-container-highest text-on-surface-variant",
  [CREDIT_NOTE_STATUS.PUBLISHED]:
    "bg-secondary-container text-on-secondary-container",
  [CREDIT_NOTE_STATUS.SENT]:
    "bg-secondary-container text-on-secondary-container",
  [CREDIT_NOTE_STATUS.CANCELLED]: "bg-tertiary-container/20 text-tertiary",
};

interface Props {
  notes: CreditNoteRow[];
  credit: InvoiceCredit;
  currencyCode: string;
  numberFormat: FormatMoneyOptions["numberFormat"];
}

/**
 * The credit notes against an invoice, with the total, the credited amount
 * and what is still open. Shown only when the invoice has credit notes.
 */
export function CreditNotesSection({
  notes,
  credit,
  currencyCode,
  numberFormat,
}: Props) {
  const t = useTranslations("invoices");
  const tCn = useTranslations("creditNotes");
  if (notes.length === 0) return null;

  const money = (amount: string, currency = currencyCode) =>
    formatMoney(Number(amount), currency, { numberFormat });
  const statusLabels: Record<number, string> = {
    [CREDIT_NOTE_STATUS.DRAFT]: tCn("statusDraft"),
    [CREDIT_NOTE_STATUS.PUBLISHED]: tCn("statusPublished"),
    [CREDIT_NOTE_STATUS.SENT]: tCn("statusSent"),
    [CREDIT_NOTE_STATUS.CANCELLED]: tCn("statusCancelled"),
  };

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

      {credit.overCredited && (
        <div
          role="alert"
          className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning flex items-start gap-2"
        >
          <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {t("creditOverWarning", { excess: money(credit.excess) })}
          </span>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="block w-full sm:table">
          <thead className="hidden sm:table-header-group">
            <tr className="border-b border-on-surface/10">
              <th className="text-left px-2 py-2 font-label text-sm text-on-surface/60">
                {t("creditNumber")}
              </th>
              <th className="text-left px-2 py-2 font-label text-sm text-on-surface/60">
                {t("creditDate")}
              </th>
              <th className="text-left px-2 py-2 font-label text-sm text-on-surface/60">
                {t("creditStatus")}
              </th>
              <th className="text-right px-2 py-2 font-label text-sm text-on-surface/60">
                {t("creditAmount")}
              </th>
            </tr>
          </thead>
          <tbody className="block sm:table-row-group">
            {notes.map((note) => (
              <tr
                key={note.id}
                className="grid grid-cols-2 items-center gap-y-1 border-b border-on-surface/5 py-2 sm:table-row sm:py-0"
              >
                <td className="order-1 sm:order-none px-2 sm:py-3 text-sm">
                  <Link
                    href={`/credit-notes/${note.id}`}
                    className="text-primary hover:underline font-mono"
                  >
                    {note.creditNoteNumber ?? t("creditDraftNumber")}
                  </Link>
                </td>
                <td className="order-3 px-2 sm:order-none sm:py-3 text-sm text-on-surface whitespace-nowrap">
                  {note.issueDate}
                </td>
                <td className="order-2 sm:order-none justify-self-end px-2 sm:py-3">
                  <Badge
                    className={statusColors[note.status] ?? ""}
                    variant="outline"
                  >
                    {statusLabels[note.status]}
                  </Badge>
                </td>
                <td className="order-4 px-2 sm:order-none sm:py-3 text-right text-sm font-mono text-on-surface">
                  {money(note.total, note.currencyCode)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <dl className="ml-auto w-full sm:w-64 space-y-1 text-sm">
        <div className="flex justify-between text-on-surface/60">
          <dt>{t("creditInvoiceTotal")}</dt>
          <dd className="font-mono">{money(credit.total)}</dd>
        </div>
        <div className="flex justify-between text-on-surface/60">
          <dt>{t("creditCredited")}</dt>
          <dd className="font-mono">{money(credit.credited)}</dd>
        </div>
        <div className="flex justify-between text-on-surface/60">
          <dt>{t("creditNet")}</dt>
          <dd className="font-mono">{money(credit.net)}</dd>
        </div>
        <div className="flex justify-between text-on-surface font-semibold border-t border-on-surface/10 pt-1">
          <dt>{t("creditOpenBalance")}</dt>
          <dd className="font-mono">{money(credit.open)}</dd>
        </div>
      </dl>
    </section>
  );
}
