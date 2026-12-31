"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Paperclip } from "lucide-react";
import { CARD } from "@/app/(app)/documents/sale-detail-parts";
import { Button } from "@/components/ui/button";

/**
 * A PDF as a local copy: the server forbids framing its own pages. The type is
 * stated here, so other bytes are never shown as a page.
 */
function usePdfCopy(href: string | null, failed: () => void) {
  const [copy, setCopy] = useState<string | null>(null);
  useEffect(() => {
    if (!href) return;
    let url: string | null = null;
    let gone = false;
    fetch(href)
      .then(async (answer) => {
        if (gone) return;
        if (!answer.ok) return failed();
        const bytes = await answer.arrayBuffer();
        if (gone) return;
        url = URL.createObjectURL(
          new Blob([bytes], { type: "application/pdf" }),
        );
        setCopy(url);
      })
      // The link to the file stays.
      .catch(() => {
        if (!gone) failed();
      });
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [href, failed]);
  return copy;
}

const focusOnMount = (box: HTMLElement | null) => box?.focus();

/**
 * A PDF is embedded only when the person asks: Chrome's viewer takes the focus
 * when it loads, and what is being typed then would be lost.
 */
function PdfPreview({
  name,
  href,
  failed,
}: {
  name: string;
  href: string;
  failed: () => void;
}) {
  const t = useTranslations("expenses.inbox");
  const [asked, setAsked] = useState(false);
  const copy = usePdfCopy(asked ? href : null, failed);
  if (!asked) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setAsked(true)}
      >
        {t("showFile")}
      </Button>
    );
  }
  // The button is gone: the focus goes to where the file appears.
  return (
    <div ref={focusOnMount} role="group" aria-label={name} tabIndex={-1}>
      {copy && (
        <iframe
          title={name}
          src={copy}
          className="h-[60vh] w-full rounded-lg"
        />
      )}
    </div>
  );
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
  const [broken, setBroken] = useState(false);
  const fail = useCallback(() => setBroken(true), []);
  const shown = href && `${href}?preview=1`;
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
      {broken && (
        <p role="status" className="text-sm text-on-surface/60">
          {t("noPreview")}
        </p>
      )}
      {shown && !broken && mimeType.startsWith("image/") && (
        <img
          src={shown}
          onError={fail}
          alt={name}
          className="max-h-[70vh] w-full object-contain"
        />
      )}
      {shown && !broken && mimeType === "application/pdf" && (
        <PdfPreview name={name} href={shown} failed={fail} />
      )}
    </section>
  );
}
