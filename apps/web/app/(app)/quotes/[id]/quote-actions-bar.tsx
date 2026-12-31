"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { toast } from "sonner";
import { Receipt, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  acceptQuote,
  convertQuote,
  deleteQuote,
  rejectQuote,
  restoreInvoice,
  restoreQuote,
  sendQuote,
} from "../../invoices/sale-actions";
import type { SaleDetail } from "../../invoices/sale-load";
import { useSaleRun } from "@/app/(app)/documents/sale-run";
import { useRefusal } from "@/components/forms/use-refusal";

/** The buttons of a quote read from `document`; each acts on the version the page was read at. */
export function QuoteActionsBar(p: { sale: SaleDetail; canWrite: boolean }) {
  const { sale } = p;
  const t = useTranslations("quotes");
  const ta = useTranslations("saleActions");
  const tf = useTranslations("saleForm");
  const router = useRouter();
  const { run, pending } = useSaleRun();
  const refusal = useRefusal();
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
      () => restoreInvoice({ id: invoiceId }),
      () => router.push(`/invoices/${invoiceId}`),
    );

  // A second convert answers the first invoice; one already saved and deleted
  // is offered for restore, never linked.
  const convert = () =>
    run<{ invoiceId: string } | null>(
      async () => {
        const r = await convertQuote(act);
        if (r.ok) return r;
        const { key, documentId } = refusal(r.error);
        if (key !== "alreadySavedGone" || !documentId) return r;
        toast.error(t("convertedDeleted"), {
          action: {
            label: ta("restore"),
            onClick: () => restore(documentId),
          },
        });
        // Said above, with the way out: no second error toast.
        return { ok: true as const, data: null };
      },
      (made) => {
        // Without a new invoice the quote still moved: show it as it is now.
        if (made) router.push(`/invoices/${made.invoiceId}`);
        else router.refresh();
      },
    );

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
