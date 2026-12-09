"use client";

import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const EXPIRY_DAYS = [1, 7, 14, 30];
const DOWNLOAD_CHOICES = [1, 3, 5, 10, 20];

/** The expiry and download-limit choices of a new share link. */
export function ShareOptions({
  expiryDays,
  maxDownloads,
  onExpiryDays,
  onMaxDownloads,
  disabled,
}: {
  expiryDays: number;
  maxDownloads: number;
  onExpiryDays: (days: number) => void;
  onMaxDownloads: (count: number) => void;
  disabled: boolean;
}) {
  const t = useTranslations("accountantShare.dialog");
  return (
    <>
      <label className="flex flex-col gap-1.5 text-sm font-medium text-on-surface">
        {t("expiryLabel")}
        <Select
          value={String(expiryDays)}
          onValueChange={(v) => onExpiryDays(Number(v))}
          disabled={disabled}
        >
          <SelectTrigger className="w-full" data-testid="share-expiry">
            <SelectValue>{t("expiryOption", { days: expiryDays })}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {EXPIRY_DAYS.map((d) => (
              <SelectItem key={d} value={String(d)}>
                {t("expiryOption", { days: d })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium text-on-surface">
        {t("downloadsLabel")}
        <Select
          value={String(maxDownloads)}
          onValueChange={(v) => onMaxDownloads(Number(v))}
          disabled={disabled}
        >
          <SelectTrigger className="w-full" data-testid="share-max-downloads">
            <SelectValue>{maxDownloads}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {DOWNLOAD_CHOICES.map((n) => (
              <SelectItem key={n} value={String(n)}>
                {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
    </>
  );
}
