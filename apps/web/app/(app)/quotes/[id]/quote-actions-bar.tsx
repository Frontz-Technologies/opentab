"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { toast } from "sonner";
import { Receipt, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  acceptQuote,
  convertQuoteToInvoice,
  deleteQuote,
  rejectQuote,
  restoreQuote,
  restoreSale,
  sendQuote,
} from "../../invoices/sale-actions";
import type { SaleDetail } from "../../invoices/sale-load";
import { useSaleRun } from "@/components/documents/sale-run";

/** The buttons of a quote read from `document`; each acts on the version the page was read at. */
export function QuoteActionsBar(p: { sale: SaleDetail; canWrite: boolean }) {
  const { sale } = p;
  const t = useTranslations("quotes");
  const ta = useTranslations("saleActions");
  const te = useTranslations("saleErrors");
  const tf = useTranslations("saleForm");
  const router = useRouter();
  const { run, pending } = useSaleRun();
  const act = { id: sale.id, version: sale.version };
  const allowed = new Set(sale.allowedActions);
  const can = (action: string) => p.canWrite && allowed.has(action);
  const invoice = sale.links.find(
    (l) => l.type === "converted_from" && l.direction === "to",
  );

  const deleted = () => {
    toast.success(t("deleted"), {
      action: {
        label: ta("undo"),
        onClick: () =>
          run(
            () => restoreQuote({ id: sale.id }),
            () => router.push(`/quotes/${sale.id}`),
          ),
      },
    });
    router.push("/quotes");
  };

  const restore = (invoiceId: string) =>
    run(
      () => restoreSale({ id: invoiceId, kind: "invoice" }),
      () => router.push(`/invoices/${invoiceId}`),
    );

  // The convert answers the first invoice, so its id is kept for the redirect;
  // an already saved and deleted one is offered for restore, never linked.
  const convert = () => {
    let made = "";
    run(
      async () => {
        const r = await convertQuoteToInvoice(act);
        if (r.ok) {
          made = r.invoiceId;
          return r;
        }
        const gone = r.key === "alreadySavedGone" ? r.documentId : undefined;
        if (!gone) return r;
        toast.error(t("convertedDeleted"), {
          action: {
            label: ta("restore"),
            onClick: () => restore(gone),
          },
        });
        // Said above, with the way out: no second error toast.
        return { ok: true as const };
      },
      () => {
        // Without a new invoice the quote still moved: show it as it is now.
        if (made) router.push(`/invoices/${made}`);
        else router.refresh();
      },
    );
  };

  const button = (
    on: boolean,
    label: string,
    icon: React.ReactNode,
    go: () => void,
  ) =>
    on && (
      <Button size="sm" variant="outline" disabled={pending} onClick={go}>
        {icon}
        {label}
      </Button>
    );

  return (
    <div className="flex flex-wrap gap-2">
      {button(
        can("send"),
        t("send"),
        <Send className="h-4 w-4 mr-1" />,
        () => confirm(t("sendConfirm")) && run(() => sendQuote(act)),
      )}
      {button(
        can("accept"),
        t("accept"),
        null,
        () => confirm(t("acceptConfirm")) && run(() => acceptQuote(act)),
      )}
      {button(
        can("reject"),
        t("reject"),
        null,
        () => confirm(t("rejectConfirm")) && run(() => rejectQuote(act)),
      )}
      {button(
        can("convert"),
        t("convertToInvoice"),
        <Receipt className="h-4 w-4 mr-1" />,
        () => confirm(t("convertConfirm")) && convert(),
      )}
      {button(
        can("delete"),
        t("delete"),
        <Trash2 className="h-4 w-4 mr-1" />,
        () =>
          confirm(t("deleteConfirm")) && run(() => deleteQuote(act), deleted),
      )}
      {sale.status === "converted" &&
        invoice?.deletedAt &&
        button(p.canWrite, t("restoreInvoice"), null, () =>
          restore(invoice.documentId),
        )}
      {sale.status === "converted" && invoice && !invoice.deletedAt && (
        <Link
          href={`/invoices/${invoice.documentId}`}
          className="text-sm text-primary hover:underline self-center"
        >
          {tf("openInvoice")}
        </Link>
      )}
    </div>
  );
}
