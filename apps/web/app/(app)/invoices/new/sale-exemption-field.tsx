"use client";

import { useTranslations } from "next-intl";
import { VAT_EXEMPTIONS, type VatExemptionId } from "@/lib/books/client";
import { FieldError, errorProps } from "@/components/invoicing/line-item-parts";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type ExemptionChoice = {
  reason: VatExemptionId | "own" | "";
  text: string;
};

interface SaleExemptionFieldProps {
  id: string;
  line: number;
  value: ExemptionChoice;
  locked: boolean;
  attempted: boolean;
  onChange: (v: ExemptionChoice) => void;
}

/** The reason for a line at 0% VAT: a choice from the list, and the text to print; own and small business need a text. */
export function SaleExemptionField({
  id,
  line,
  value,
  locked,
  attempted,
  onChange,
}: SaleExemptionFieldProps) {
  const t = useTranslations("vatExemption");
  const errId = `${id}-exemption-error`;
  const reasonError = attempted && value.reason === "";
  const needsText = value.reason === "own" || value.reason === "smallBusiness";
  const textError = attempted && needsText && value.text.trim() === "";

  return (
    <div className="col-span-2 md:col-span-full flex flex-col gap-2 sm:flex-row">
      <div className="min-w-0 sm:flex-1">
        <Label
          htmlFor={`${id}-exemption`}
          className="block text-sm font-label text-on-surface/60 mb-1"
        >
          {t("label")}
        </Label>
        <Select
          value={value.reason || undefined}
          onValueChange={(r) =>
            onChange({
              reason: r as VatExemptionId | "own",
              text: r === "smallBusiness" ? t("smallBusinessText") : "",
            })
          }
          disabled={locked}
        >
          <SelectTrigger
            id={`${id}-exemption`}
            className="w-full min-w-0"
            aria-label={`${t("label")} ${line}`}
            {...errorProps(reasonError, errId)}
          >
            <SelectValue placeholder={t("placeholder")} />
          </SelectTrigger>
          <SelectContent>
            {VAT_EXEMPTIONS.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {t(`reason.${entry.id}`)}
              </SelectItem>
            ))}
            <SelectItem value="own">{t("reason.own")}</SelectItem>
          </SelectContent>
        </Select>
        <FieldError
          id={errId}
          message={reasonError ? t("required", { line }) : undefined}
        />
      </div>
      {value.reason !== "" && (
        <div className="min-w-0 sm:flex-1">
          <Label
            htmlFor={`${id}-exemption-text`}
            className="block text-sm font-label text-on-surface/60 mb-1"
          >
            {needsText ? t("text") : t("textOptional")}
          </Label>
          <Input
            id={`${id}-exemption-text`}
            aria-label={`${t("text")} ${line}`}
            maxLength={500}
            value={value.text}
            onChange={(e) => onChange({ ...value, text: e.target.value })}
            {...errorProps(textError, errId)}
          />
          <FieldError
            id={errId}
            message={textError ? t("requiredText", { line }) : undefined}
          />
        </div>
      )}
    </div>
  );
}
