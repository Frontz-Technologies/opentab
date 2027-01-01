"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast as notify } from "sonner";
import { capabilityErrorMessage } from "@/components/forms/capability-error";
import type { Product } from "@opentab/db/schema";
import type { VatRate } from "@/lib/country";
import { FormCheckbox } from "@/components/ui/form-checkbox";
import { MoneyInput } from "@/components/ui/money-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { RequiredFieldsHint } from "@/components/forms/required-fields-hint";
import {
  Field,
  SectionHeading,
  inputClass,
} from "@/components/forms/form-field";
import { createProduct, updateProduct } from "../actions";
import { LINE_CATEGORIES } from "@/lib/entities";
import { Money, UNIT_CODES } from "@/lib/books/client";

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

interface ProductFormProps {
  product?: Product;
  vatRates: VatRate[];
}

export function ProductForm({ product, vatRates }: ProductFormProps) {
  const t = useTranslations("products");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [toast, setToast] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [unitPrice, setUnitPrice] = useState<string>(
    product ? new Money(product.unitPrice).toFixed() : "",
  );
  const [unitCode, setUnitCode] = useState<string>(product?.unitCode ?? "C62");
  const [categoryCode, setCategoryCode] = useState<string>(
    product?.categoryCode ?? "S",
  );
  // The database returns "24.0000", the options are keyed "24".
  const storedRate = product?.rate == null ? "" : String(Number(product.rate));
  const [rate, setRate] = useState<string>(storedRate);
  const [active, setActive] = useState<boolean>(product?.active ?? true);
  // Only a taxable product carries a rate of its own, and never 0.
  const taxable = categoryCode === "S";
  const rateOptions = withStoredRate(vatRates, storedRate).filter(
    (r) => Number(r.rate) > 0,
  );

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    // Ensure active is set
    if (!formData.has("active")) {
      formData.set("active", "false");
    }
    startTransition(async () => {
      try {
        const result = product
          ? await updateProduct(product.id, formData)
          : await createProduct(formData);
        if (result.ok) {
          setToast({ type: "success", message: t("saved") });
          if (!product) {
            router.push("/products");
          }
        } else if (result.error.code === "forbidden") {
          notify.error(tCommon("noPermission"));
        } else {
          setToast({
            type: "error",
            message: capabilityErrorMessage(result.error, tCommon),
          });
        }
      } catch {
        setToast({ type: "error", message: "Failed to save product" });
      }
      setTimeout(() => setToast(null), 4000);
    });
  }

  return (
    <>
      {toast && (
        <div
          className={`mb-6 px-4 py-3 rounded-xl text-sm font-medium ${
            toast.type === "success"
              ? "bg-primary/10 text-primary"
              : "bg-destructive/10 text-destructive"
          }`}
        >
          {toast.message}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-10">
        {/* Product Info */}
        <section className="bg-surface-container rounded-2xl p-6 space-y-5">
          <SectionHeading>{t("name")}</SectionHeading>
          <div className="grid grid-cols-1 gap-5">
            <Field label={t("name")} required>
              <input
                type="text"
                name="name"
                className={inputClass}
                placeholder="Web Development"
                defaultValue={product?.name ?? ""}
                required
              />
            </Field>
            <Field label={t("description")}>
              <textarea
                name="description"
                className="w-full bg-surface-container-lowest border-none rounded-xl px-4 py-3 text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:bg-surface-container-high transition-colors min-h-[80px] resize-y"
                placeholder="Optional description"
                defaultValue={product?.description ?? ""}
              />
            </Field>
          </div>
        </section>

        {/* Pricing */}
        <section className="bg-surface-container rounded-2xl p-6 space-y-5">
          <SectionHeading>{t("unitPrice")}</SectionHeading>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <Field label={t("unitPrice")} required>
              <MoneyInput
                value={unitPrice}
                onChange={setUnitPrice}
                decimalScale={6}
                placeholder="100.00"
                aria-label={t("unitPrice")}
                className="h-12 rounded-xl text-left bg-surface-container-lowest border-none px-4"
              />
              <input type="hidden" name="unitPrice" value={unitPrice} />
            </Field>
            <Field label={t("unit")}>
              <Select value={unitCode} onValueChange={(v) => setUnitCode(v)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UNIT_CODES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {t(`unitCodes.${code}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <input type="hidden" name="unitCode" value={unitCode} />
            </Field>
          </div>
        </section>

        {/* Tax */}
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

        {/* Status */}
        <section className="bg-surface-container rounded-2xl p-6 space-y-5">
          <div className="flex items-center gap-3">
            <FormCheckbox
              id="active-toggle"
              name="active"
              checkedValue="true"
              uncheckedValue="false"
              checked={active}
              onCheckedChange={setActive}
            />
            <label
              htmlFor="active-toggle"
              className="font-medium text-sm text-on-surface cursor-pointer"
            >
              {t("active")}
            </label>
          </div>
        </section>

        <RequiredFieldsHint />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending}
            className="h-12 px-8 rounded-xl btn-gradient text-on-primary font-bold text-sm transition-transform active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isPending
              ? tCommon("saving")
              : product
                ? tCommon("save")
                : t("addProduct")}
          </button>
        </div>
      </form>
    </>
  );
}
