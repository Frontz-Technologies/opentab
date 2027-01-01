"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { Product } from "@opentab/db/schema";
import type { VatRate } from "@/lib/country";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, SectionHeading } from "@/components/forms/form-field";
import { LINE_CATEGORIES } from "@/lib/books/client";

/** A select item cannot be empty, so "no rate" is this value in the list and "" in the form. */
const NO_RATE = "none";

/** A rate the country no longer lists must stay visible, or saving would drop it. */
function withStoredRate(vatRates: VatRate[], stored: string): VatRate[] {
  if (stored === "" || vatRates.some((vr) => String(vr.rate) === stored)) {
    return vatRates;
  }
  return [
    { rate: Number(stored), label: `${stored}%`, isDefault: false },
    ...vatRates,
  ];
}

/** The VAT category of a product, and the rate a taxable one may carry. */
export function TaxSection({
  product,
  vatRates,
}: {
  product?: Product;
  vatRates: VatRate[];
}) {
  const t = useTranslations("products");
  const [categoryCode, setCategoryCode] = useState<string>(
    product?.categoryCode ?? "S",
  );
  // The database returns "24.0000", the options are keyed "24".
  const storedRate = product?.rate == null ? "" : String(Number(product.rate));
  const [rate, setRate] = useState<string>(storedRate);
  // Only a taxable product carries a rate of its own, and never 0.
  const taxable = categoryCode === "S";
  const rateOptions = withStoredRate(vatRates, storedRate).filter(
    (r) => Number(r.rate) > 0,
  );

  return (
    <section className="bg-surface-container rounded-2xl p-6 space-y-5">
      <SectionHeading>{t("taxCategory")}</SectionHeading>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <Field label={t("taxCategory")}>
          <Select
            value={categoryCode}
            onValueChange={(v) => setCategoryCode(v)}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LINE_CATEGORIES.map((code) => (
                <SelectItem key={code} value={code}>
                  {t(`categories.${code}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <input type="hidden" name="categoryCode" value={categoryCode} />
          <input type="hidden" name="rate" value={taxable ? rate : ""} />
        </Field>
        {taxable && (
          <Field label={t("vatRate")} hint={t("vatRateHelp")}>
            <Select
              value={rate}
              onValueChange={(v) => setRate(v === NO_RATE ? "" : v)}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="---" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_RATE}>{t("vatRateNone")}</SelectItem>
                {rateOptions.map((vr) => (
                  <SelectItem key={vr.rate} value={String(vr.rate)}>
                    {vr.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
      </div>
    </section>
  );
}
