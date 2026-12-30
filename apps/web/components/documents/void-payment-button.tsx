"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { voidSalePayment } from "@/app/(app)/invoices/sale-actions";
import { useSaleRun } from "./sale-run";

/** Takes one payment back after a confirmation. */
export function VoidPaymentButton(p: { paymentId: string; invoiceId: string }) {
  const t = useTranslations("saleActions");
  const { run, pending } = useSaleRun();
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-auto whitespace-normal"
      disabled={pending}
      onClick={() =>
        confirm(t("voidPaymentConfirm")) &&
        run(() => voidSalePayment({ id: p.paymentId, invoiceId: p.invoiceId }))
      }
    >
      {t("voidPayment")}
    </Button>
  );
}
