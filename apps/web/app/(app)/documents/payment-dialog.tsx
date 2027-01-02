"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { recordBillPayment } from "@/app/(app)/expenses/bill-actions";
import {
  getSaleRate,
  recordInvoicePayment,
} from "@/app/(app)/invoices/sale-actions";
import { useRefusal } from "@/components/forms/use-refusal";
import { randomUUID } from "@/lib/random-uuid";
import { purchaseErrorKey, saleErrorKey } from "@/lib/invoicing/client";
import { checkAmount } from "@/app/(app)/invoices/sale-payment-check";

type Props = {
  id: string;
  openBalance: string;
  currencyCode: string;
  baseCurrency: string;
  today: string;
  /** A bill's payment is recorded from the expense page. */
  kind?: "bill";
  onClose: () => void;
};

export function PaymentDialog(p: Props) {
  const t = useTranslations("saleActions");
  const te = useTranslations("saleErrors");
  const router = useRouter();
  const refusal = useRefusal(
    p.kind === "bill" ? purchaseErrorKey : saleErrorKey,
  );
  const foreign = p.currencyCode !== p.baseCurrency;
  const [amount, setAmount] = useState(p.openBalance);
  const [date, setDate] = useState(p.today);
  const [rate, setRate] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(() => randomUUID());
  // The first try may have been saved: a new key could then pay twice, the old one is refused for other input.
  const [unsure, setUnsure] = useState(false);
  const edit = (set: (v: string) => void) => (v: string) => {
    set(v);
    if (!unsure) setAttempt(randomUUID());
  };

  // A rate the person typed always wins over a looked-up one.
  const typedRate = useRef(false);
  const typeRate = (v: string) => {
    typedRate.current = v !== "";
    setRate(v);
    setProblem(null);
  };
  const changeDate = (v: string) => {
    // The old day's rate must not be saved while the new one is looked up.
    if (!typedRate.current) setRate("");
    setDate(v);
  };

  useEffect(() => {
    if (!foreign || typedRate.current) return;
    let current = true;
    getSaleRate({ currency: p.currencyCode, date }).then((r) => {
      if (!current || typedRate.current) return;
      if (r.ok) {
        setRate(r.data.rate);
        setProblem(null);
      } else {
        setRate("");
        setProblem(refusal(r.error).text);
      }
    });
    return () => {
      current = false;
    };
  }, [foreign, p.currencyCode, date, refusal]);

  async function save() {
    // Greek and Spanish keyboards type a decimal comma.
    const paid = amount.trim().replace(",", ".");
    const bad = checkAmount(paid, p.openBalance);
    if (bad) {
      setProblem(
        bad === "exceedsOpen"
          ? te("exceedsOpen", { amount: `${p.openBalance} ${p.currencyCode}` })
          : t(bad === "zero" ? "amountZero" : "amountInvalid"),
      );
      return;
    }
    const fx = rate.trim();
    if (foreign && !/^\d{1,6}(\.\d{1,8})?$/.test(fx)) {
      setProblem(te(fx ? "rateInvalid" : "rateRequired"));
      return;
    }
    setBusy(true);
    try {
      const input = {
        id: p.id,
        paidOn: date,
        amount: paid,
        ...(foreign && { exchangeRate: fx }),
      };
      const record =
        p.kind === "bill" ? recordBillPayment : recordInvoicePayment;
      const r = await record(input, attempt);
      if (r.ok) {
        toast.success(t("paymentRecorded"));
        p.onClose();
      } else {
        const { key, text } = refusal(r.error);
        setUnsure(["changedElsewhere", "generic"].includes(key));
        const stale = key === "changedElsewhere";
        setProblem(stale ? te("changedElsewhereShown") : text);
        // As the other actions: the page shows what is there now.
        if (stale) router.refresh();
      }
    } catch {
      setUnsure(true);
      setProblem(t("answerLost"));
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && p.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("recordPayment")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Label htmlFor="pay-amount">{t("paymentAmount")}</Label>
          <Input
            id="pay-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => edit(setAmount)(e.target.value)}
          />
          <Label htmlFor="pay-date">{t("paymentDate")}</Label>
          <Input
            id="pay-date"
            type="date"
            value={date}
            onChange={(e) => edit(changeDate)(e.target.value)}
          />
          {foreign && (
            <>
              <Label htmlFor="pay-rate">{t("paymentRate")}</Label>
              <Input
                id="pay-rate"
                inputMode="decimal"
                value={rate}
                onChange={(e) =>
                  edit(typeRate)(e.target.value.replace(",", "."))
                }
              />
            </>
          )}
          {problem && (
            <p role="alert" className="text-sm text-error">
              {problem}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={p.onClose}>
            {t("back")}
          </Button>
          <Button onClick={save} disabled={busy}>
            {t("recordPayment")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
