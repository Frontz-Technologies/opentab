"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { voidPayment } from "@/app/(app)/invoices/sale-actions";
import { purchaseErrorKey, saleErrorKey } from "@/lib/invoicing/client";
import { useSaleRun } from "./sale-run";

/** Takes one payment back after a confirmation. */
export function VoidPaymentButton(p: {
  paymentId: string;
  /** A bill's payment is voided from the expense page. */
  kind?: "bill";
  /** The app made this payment by itself: taking it back is "Undo". */
  automatic?: boolean;
}) {
  const t = useTranslations("saleActions");
  const tProof = useTranslations("expenses.proof");
  const { run, pending } = useSaleRun(
    p.kind === "bill" ? purchaseErrorKey : saleErrorKey,
  );
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-auto whitespace-normal"
      disabled={pending}
      data-testid={p.automatic ? "payment-undo" : undefined}
      onClick={() =>
        confirm(
          p.automatic
            ? tProof("undoConfirm")
            : t(p.kind ? "voidBillPaymentConfirm" : "voidPaymentConfirm"),
        ) && run(() => voidPayment({ id: p.paymentId }))
      }
    >
      {p.automatic ? tProof("undo") : t("voidPayment")}
    </Button>
  );
}
