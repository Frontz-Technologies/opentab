"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Copy, MinusCircle, Pencil, Trash2 } from "lucide-react";
import { PaymentDialog } from "@/components/documents/payment-dialog";
import { useSaleRun } from "@/components/documents/sale-run";
import { Button } from "@/components/ui/button";
import { deleteExpenseDocument } from "../bill-actions";

interface Props {
  id: string;
  kind: "bill" | "supplier_credit";
  /** A paid expense is voided together with its payment, after one question. */
  paid: boolean;
  canRecordPayment: boolean;
  openBalance: string | null;
  currencyCode: string;
  baseCurrency: string;
  today: string;
}

/** The buttons of a booked expense, for roles that may change it. */
export function ExpenseActions(p: Props) {
  const t = useTranslations("expenses");
  const ta = useTranslations("saleActions");
  const router = useRouter();
  const { run, pending } = useSaleRun();
  const [paying, setPaying] = useState(false);

  function remove() {
    if (!confirm(t(p.paid ? "deletePaidConfirm" : "deleteConfirm"))) return;
    run(
      () =>
        deleteExpenseDocument({
          id: p.id,
          kind: p.kind,
          withPayment: p.paid,
        }),
      () => {
        toast.success(t("needs.done"));
        router.push("/expenses");
      },
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      {p.canRecordPayment && (
        <Button size="sm" onClick={() => setPaying(true)}>
          {ta("recordPayment")}
        </Button>
      )}
      <Link href={`/expenses/${p.id}/edit`}>
        <Button variant="outline" size="sm">
          <Pencil className="h-4 w-4 mr-1" />
          {t("edit")}
        </Button>
      </Link>
      <Link href={`/expenses/new?from=${p.id}`}>
        <Button variant="outline" size="sm">
          <Copy className="h-4 w-4 mr-1" />
          {t("createLikeThis")}
        </Button>
      </Link>
      {p.kind === "bill" && (
        <Link href={`/expenses/new?credit=${p.id}`}>
          <Button variant="outline" size="sm">
            <MinusCircle className="h-4 w-4 mr-1" />
            {t("addCredit")}
          </Button>
        </Link>
      )}
      <Button variant="outline" size="sm" onClick={remove} disabled={pending}>
        <Trash2 className="h-4 w-4 mr-1" />
        {t("delete")}
      </Button>
      {paying && p.openBalance !== null && (
        <PaymentDialog
          id={p.id}
          kind="bill"
          openBalance={p.openBalance}
          currencyCode={p.currencyCode}
          baseCurrency={p.baseCurrency}
          today={p.today}
          onClose={() => setPaying(false)}
        />
      )}
    </div>
  );
}
