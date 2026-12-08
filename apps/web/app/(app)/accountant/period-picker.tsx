"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface PeriodPickerProps {
  period: string;
  /** Latest selectable month, YYYY-MM. */
  max: string;
}

export function PeriodPicker({ period, max }: PeriodPickerProps) {
  const t = useTranslations("accountant.period");
  const router = useRouter();

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="accountant-period">{t("label")}</Label>
      <Input
        id="accountant-period"
        type="month"
        value={period}
        min="2000-01"
        max={max}
        onChange={(e) => {
          if (e.target.value) {
            router.push(`/accountant?period=${e.target.value}`);
          }
        }}
        className="w-48"
      />
    </div>
  );
}
