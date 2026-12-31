"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CheckCircle2, FileCheck2, Send, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { saleActionsOf } from "../sale-screen-actions";
import type { SaleDetail } from "../sale-load";
import { SALE_SCREENS, type IssuedSaleKind } from "../sale-screen";
import { useSaleRun } from "@/app/(app)/documents/sale-run";
import { CancelDialog } from "./cancel-dialog";
import { saleButtons } from "./sale-buttons";
import { PaymentDialog } from "@/app/(app)/documents/payment-dialog";

/** The toast and confirm keys of the send button and the delete toast, per kind. */
function barTexts(kind: IssuedSaleKind) {
  return kind === "credit_note"
    ? {
        group: "creditNotes",
        sendConfirm: "markSentConfirm",
        sendConfirmTax: "markSentConfirmTax",
        sendQueued: "sendQueued",
        markedSent: "markedSent",
        deleted: "deleted",
      }
    : {
        group: "saleActions",
        sendConfirm: "sendConfirm",
        sendConfirmTax: "sendConfirmTax",
        sendQueued: "sendQueued",
        markedSent: "markedSent",
        deleted: "deleted",
      };
}

/** The buttons of an invoice read from `document`; each acts on the version the page was read at. */
export function SaleActionsBar(p: {
  sale: SaleDetail;
  canWrite: boolean;
  baseCurrency: string;
  today: string;
  sendsToTaxAuthority: boolean;
}) {
  const { sale } = p;
  const kind: IssuedSaleKind =
    sale.kind === "credit_note" ? "credit_note" : "invoice";
  const screen = SALE_SCREENS[kind];
  const t = useTranslations("invoices");
  const tk = useTranslations(screen.texts);
  const ta = useTranslations("saleActions");
  const bt = barTexts(kind);
  const st = useTranslations(bt.group);
  const router = useRouter();
  const { run, pending } = useSaleRun();
  const [dialog, setDialog] = useState<"pay" | "cancel" | null>(null);
  const show = saleButtons(sale, p.canWrite);
  const act = { id: sale.id, version: sale.version };
  const actions = saleActionsOf(kind);
  const validCopy = sale.submissions.some(
    (s) => s.integration === "mydata" && s.current && s.status === "confirmed",
  );
  // OpenTab does not cancel credit notes at the tax authority: their copy stays valid there.
  const cancelKey = !validCopy
    ? "cancelConfirm"
    : kind === "credit_note" || !p.sendsToTaxAuthority
      ? "cancelConfirmStaysAtMydata"
      : "cancelConfirmTax";

  const deleted = () => {
    toast.success(st(bt.deleted), {
      action: {
        label: ta("undo"),
        onClick: () =>
          run(
            () => actions.restore({ id: sale.id }),
            () => router.push(`${screen.path}/${sale.id}`),
          ),
      },
    });
    router.push(screen.path);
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
        () => confirm(tk("publishConfirm")) && run(() => actions.issue(act)),
      )}
      {button(
        show.send,
        tk("send"),
        <Send className="h-4 w-4 mr-1" />,
        () =>
          confirm(
            st(p.sendsToTaxAuthority ? bt.sendConfirmTax : bt.sendConfirm),
          ) &&
          run(
            () => actions.send(act),
            () =>
              toast.success(
                st(p.sendsToTaxAuthority ? bt.sendQueued : bt.markedSent),
              ),
          ),
      )}
      {button(
        show.pay,
        ta("recordPayment"),
        <CheckCircle2 className="h-4 w-4 mr-1" />,
        () => setDialog("pay"),
      )}
      {button(show.cancel, tk("cancel"), null, () => setDialog("cancel"))}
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
          confirm(tk("deleteConfirm")) &&
          run(() => actions.remove(act), deleted),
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
          texts={screen.texts}
          confirmKey={cancelKey}
          validCopy={validCopy && kind === "invoice"}
          pending={pending}
          onConfirm={() => {
            const close = () => setDialog(null);
            run(() => actions.cancel(act), close, close);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
