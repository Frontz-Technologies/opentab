"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";

/**
 * A PDF as a local copy: the server forbids framing its own pages. The type is
 * stated here, so other bytes are never shown as a page.
 */
function usePdfCopy(href: string | null) {
  const [copy, setCopy] = useState<string | null>(null);
  useEffect(() => {
    if (!href) return;
    let url: string | null = null;
    let gone = false;
    fetch(href)
      .then(async (answer) => {
        if (!answer.ok || gone) return;
        const bytes = await answer.arrayBuffer();
        if (gone) return;
        url = URL.createObjectURL(
          new Blob([bytes], { type: "application/pdf" }),
        );
        setCopy(url);
      })
      // The link to the file stays.
      .catch(() => {});
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [href]);
  return copy;
}

/** The file of the inbox item, beside the form that types its bill. */
export function InboxFile({
  name,
  mimeType,
  href,
}: {
  name: string;
  mimeType: string;
  /** Null: the stored file is gone. */
  href: string | null;
}) {
  const t = useTranslations("expenses.inbox");
  const pdf = usePdfCopy(mimeType === "application/pdf" ? href : null);
  return (
    <section
      data-testid="inbox-file"
      aria-label={t("file")}
      className={`${CARD} space-y-3 xl:sticky xl:top-6`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Paperclip aria-hidden className="h-[18px] w-[18px] shrink-0" />
        <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
          {name}
        </span>
      </div>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="inline-block text-sm underline"
        >
          {t("openFile")}
        </a>
      )}
      {href && mimeType.startsWith("image/") && (
        // eslint-disable-next-line @next/next/no-img-element -- a private file of this organisation
        <img
          src={href}
          alt={name}
          className="max-h-[70vh] w-full object-contain"
        />
      )}
      {pdf && (
        <iframe title={name} src={pdf} className="h-[60vh] w-full rounded-lg" />
      )}
    </section>
  );
}
