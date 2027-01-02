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

// A change made just before Continue is never asked, so the import never waits.
const DELAY_MS = 400;

/** Which spellings of the file use which contact, asked again on every change. */
export function ContactPreview({
  request,
}: {
  request: ContactPreviewRequest;
}) {
  const t = useTranslations("import");
  const [answer, setAnswer] = useState<{
    to: string;
    preview: Preview | null;
  }>();
  const asked = JSON.stringify(request);

  useEffect(() => {
    let stale = false;
    const answered = (preview: Preview | null) => {
      if (!stale) setAnswer({ to: asked, preview });
    };
    const timer = setTimeout(() => {
      previewContacts(JSON.parse(asked))
        .then((result) => answered(result.ok ? result.data : null))
        .catch(() => answered(null));
    }, DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [asked]);

  // An answer to an earlier mapping or choice is never shown.
  if (answer?.to !== asked) return null;
  const { preview } = answer;
  if (!preview)
    return (
      <p className="text-sm text-on-surface-variant">
        {t("contactPreviewFailed")}
      </p>
    );
  if (!preview.total) return null;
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
