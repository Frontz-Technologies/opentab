"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { importNotInvoiceFile } from "./control-actions";

export interface NotInvoiceFile {
  id: string;
  fileName: string | null;
  fetchedAt: Date | null;
}

/** Files the AI judged not to be invoices, each with "Import anyway". */
export function NotInvoiceList({ files }: { files: NotInvoiceFile[] }) {
  const t = useTranslations("settings.mailbox.controls");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const [pending, startTransition] = useTransition();
  const [gone, setGone] = useState<string[]>([]);
  const shown = files.filter((f) => !gone.includes(f.id));
  if (shown.length === 0) return null;

  function importAnyway(id: string) {
    startTransition(async () => {
      const result = await importNotInvoiceFile({ inboundDocumentId: id });
      // A file already imported elsewhere also leaves the list.
      if (result.ok || result.code === "not_found") {
        setGone((g) => [...g, id]);
        if (result.ok) toast.success(t("imported"));
      } else if (result.code === "forbidden") {
        toast.error(tCommon("noPermission"));
      } else {
        toast.error(t(`errors.${result.code}`));
      }
    });
  }

  return (
    <section className="space-y-3 rounded-2xl bg-surface-container-low p-6">
      <h2 className="text-base font-semibold">{t("notInvoiceTitle")}</h2>
      <p className="text-sm text-on-surface-variant">{t("notInvoiceBody")}</p>
      <ul className="space-y-2">
        {shown.map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 break-words text-sm text-on-surface-variant">
              {f.fileName ?? t("unnamed")}
              {f.fetchedAt &&
                `, ${format.dateTime(f.fetchedAt, { dateStyle: "medium" })}`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => importAnyway(f.id)}
            >
              {t("importAnyway")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
