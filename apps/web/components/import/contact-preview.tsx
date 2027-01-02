"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { previewContacts } from "@/app/(app)/import/[entity]/actions";

export interface ContactPreviewRequest {
  entityKey: string;
  importId: string;
  mapping: Record<string, string | null>;
  skippedByUser: number[];
  createContacts: boolean;
  pricesIncludeTax: boolean;
  numberFormat: string;
}

type Preview = { lines: { key: string; values?: object }[]; total: number };

/** Which spellings of the file use which contact, asked again on every change. */
export function ContactPreview({
  request,
}: {
  request: ContactPreviewRequest;
}) {
  const t = useTranslations("import");
  const [answer, setAnswer] = useState<{ to: string } & Preview>();
  const asked = JSON.stringify(request);

  useEffect(() => {
    let stale = false;
    // A failed preview shows nothing: the import reports its own errors.
    previewContacts(JSON.parse(asked))
      .then((result) => {
        if (!stale && result.ok) setAnswer({ to: asked, ...result.data });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [asked]);

  // An answer to an earlier mapping or choice is never shown.
  const preview = answer?.to === asked ? answer : null;
  if (!preview?.total) return null;
  const more = preview.total - preview.lines.length;
  return (
    <section
      data-testid="contact-preview"
      className="rounded-xl bg-surface-container p-4 text-sm text-on-surface"
    >
      <h2 className="font-label">{t("contactPreviewTitle")}</h2>
      <ul className="mt-2 space-y-1 [overflow-wrap:anywhere]">
        {preview.lines.map((line) => (
          <li key={JSON.stringify(line)}>
            {t(line.key as "contactPreviewTitle", line.values as never)}
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="mt-2 text-on-surface-variant">
          {t("contactPreviewMore", { count: more })}
        </p>
      )}
    </section>
  );
}
