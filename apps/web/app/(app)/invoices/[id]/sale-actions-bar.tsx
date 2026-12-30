"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, FileCheck2, Send, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  cancelSale,
  deleteSale,
  issueSale,
  restoreSale,
  sendSale,
} from "../sale-actions";
import type { SaleDetail } from "../sale-load";
import { useSaleRun } from "../sale-run";
import { CancelDialog } from "./cancel-dialog";
import { saleButtons } from "./sale-buttons";
import { PaymentDialog } from "./payment-dialog";

/** The buttons of an invoice read from `document`; each acts on the version the page was read at. */
export function SaleActionsBar(p: {
  sale: SaleDetail;
  canWrite: boolean;
  baseCurrency: string;
  today: string;
  sendsToTaxAuthority: boolean;
}) {
  const { sale } = p;
  const t = useTranslations("invoices");
  const ta = useTranslations("saleActions");
  const router = useRouter();
  const { run, pending } = useSaleRun();
  const [dialog, setDialog] = useState<"pay" | "cancel" | null>(null);
  const show = saleButtons(sale, p.canWrite);
  const act = { id: sale.id, version: sale.version };
  const validCopy = sale.submissions.some(
    (s) => s.integration === "mydata" && s.current && s.status === "confirmed",
  );
  const cancelKey = !validCopy
    ? "cancelConfirm"
    : p.sendsToTaxAuthority
      ? "cancelConfirmTax"
      : "cancelConfirmStaysAtMydata";

  const deleted = () => {
    toast.success(ta("deleted"), {
      action: {
        label: ta("undo"),
        onClick: () =>
          run(
            () => restoreSale({ id: sale.id }),
            () => router.push(`/invoices/${sale.id}`),
          ),
      },
    });
    router.push("/invoices");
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
        show.issue,
        t("publish"),
        <FileCheck2 className="h-4 w-4 mr-1" />,
        () => confirm(t("publishConfirm")) && run(() => issueSale(act)),
      )}
      {button(
        show.send,
        t("send"),
        <Send className="h-4 w-4 mr-1" />,
        () =>
          confirm(
            ta(p.sendsToTaxAuthority ? "sendConfirmTax" : "sendConfirm"),
          ) &&
          run(
            () => sendSale(act),
            () => toast.success(ta("sendQueued")),
          ),
      )}
      {button(
        show.pay,
        ta("recordPayment"),
        <CheckCircle2 className="h-4 w-4 mr-1" />,
        () => setDialog("pay"),
      )}
      {button(show.cancel, t("cancel"), null, () => setDialog("cancel"))}
      {show.cancelPaymentFirst && (
        <span className="text-sm text-on-surface/60">
          {ta("cancelPaymentFirst")}
        </span>
      )}
      {show.cancelCreditFirst && (
        <span className="text-sm text-on-surface/60">
          {ta("cancelCreditFirst")}
        </span>
      )}
      {button(
        show.credit,
        t("issueCreditNote"),
        <Undo2 className="h-4 w-4 mr-1" />,
        () => router.push(`/credit-notes/new?invoiceId=${sale.id}`),
      )}
      {button(
        show.delete,
        t("delete"),
        <Trash2 className="h-4 w-4 mr-1" />,
        () =>
          confirm(t("deleteConfirm")) && run(() => deleteSale(act), deleted),
      )}
      {dialog === "pay" && (
        <PaymentDialog
          id={sale.id}
          openBalance={sale.openBalance ?? "0.00"}
          currencyCode={sale.currencyCode}
          baseCurrency={p.baseCurrency}
          today={p.today}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "cancel" && (
        <CancelDialog
          id={sale.id}
          confirmKey={cancelKey}
          validCopy={validCopy}
          pending={pending}
          onConfirm={() =>
            run(
              () => cancelSale(act),
              () => setDialog(null),
            )
          }
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
