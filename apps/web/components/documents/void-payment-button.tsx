"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { voidBillPayment } from "@/app/(app)/expenses/bill-actions";
import { voidSalePayment } from "@/app/(app)/invoices/sale-actions";
import { useSaleRun } from "./sale-run";

/** Takes one payment back after a confirmation. */
export function VoidPaymentButton(p: {
  paymentId: string;
  documentId: string;
  /** A bill's payment is voided from the expense page. */
  kind?: "bill";
}) {
  const t = useTranslations("saleActions");
  const { run, pending } = useSaleRun();
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-auto whitespace-normal"
      disabled={pending}
      onClick={() =>
        confirm(t(p.kind ? "voidBillPaymentConfirm" : "voidPaymentConfirm")) &&
        run(() =>
          p.kind === "bill"
            ? voidBillPayment({ id: p.paymentId, documentId: p.documentId })
            : voidSalePayment({ id: p.paymentId, invoiceId: p.documentId }),
        )
      }
    >
      {t("voidPayment")}
    </Button>
  );
}
