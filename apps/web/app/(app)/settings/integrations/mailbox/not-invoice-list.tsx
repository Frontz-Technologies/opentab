"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";

export interface NotInvoiceFile {
  id: string;
  fileName: string | null;
  fetchedAt: Date | null;
}

/** Files the AI judged not to be invoices; "Import anyway" opens the bill form. */
export function NotInvoiceList({ files }: { files: NotInvoiceFile[] }) {
  const t = useTranslations("settings.mailbox.controls");
  const format = useFormatter();
  if (files.length === 0) return null;

  return (
    <section className="space-y-3 rounded-2xl bg-surface-container-low p-6">
      <h2 className="text-base font-semibold">{t("notInvoiceTitle")}</h2>
      <p className="text-sm text-on-surface-variant">{t("notInvoiceBody")}</p>
      <ul className="space-y-2">
        {files.map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-words text-sm text-on-surface-variant">
              {f.fileName ?? t("unnamed")}
              {f.fetchedAt &&
                `, ${format.dateTime(f.fetchedAt, { dateStyle: "medium" })}`}
            </span>
            <Link
              href={`/expenses/new?inbox=${f.id}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              {t("importAnyway")}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
