"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { getSaleRate } from "@/app/(app)/invoices/sale-actions";
import { useRefusal } from "@/components/forms/use-refusal";

type Props = {
  currency: string;
  base: string;
  date: string;
  value: string;
  touched: boolean;
  error?: string;
  onFill: (rate: string) => void;
  onType: (rate: string) => void;
};

/** The exchange rate field of the sale form: looks the day's rate up and reports what the user typed. */
export function SaleRateField({
  currency,
  base,
  date,
  value,
  touched,
  error,
  onFill,
  onType,
}: Props) {
  const t = useTranslations("saleForm");
  const te = useTranslations("saleErrors");
  const refusal = useRefusal();
  const [problem, setProblem] = useState<string | null>(null);
  const shown = error ?? problem;

  useEffect(() => {
    if (currency === base || !date || touched) return;
    let current = true;
    // the old day's rate must not be saved while the new one is looked up
    onFill("");
    getSaleRate({ currency, date })
      .then((r) => {
        if (!current) return;
        if (r.ok) {
          onFill(r.data.rate);
          setProblem(null);
        } else {
          onFill("");
          setProblem(refusal(r.error).text);
        }
      })
      .catch(() => {
        if (current) setProblem(te("generic"));
      });
    return () => {
      current = false;
    };
  }, [currency, base, date, touched, onFill, te, refusal]);

  if (currency === base || !date) return null;

  return (
    <div>
      <label
        htmlFor="sale-rate"
        className="block text-sm font-label text-on-surface/60 mb-1"
      >
        {t("rate", { currency, base })}
      </label>
      <Input
        id="sale-rate"
        name="exchangeRate"
        inputMode="decimal"
        value={value}
        onChange={(e) => {
          // Greek and Spanish keyboards type a decimal comma
          setProblem(null);
          onType(e.target.value.replace(",", "."));
        }}
        aria-invalid={shown ? "true" : undefined}
        aria-describedby={shown ? "sale-rate-error" : undefined}
      />
      {shown ? (
        <p
          id="sale-rate-error"
          role="alert"
          className="mt-1 text-xs text-error"
        >
          {shown}
        </p>
      ) : null}
    </div>
  );
}
