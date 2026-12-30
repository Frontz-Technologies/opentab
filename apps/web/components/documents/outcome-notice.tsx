"use client";

import { useEffect, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatMoney } from "@/lib/currency";
import type { DocumentOutcome } from "./use-document-submit";

/** The box of a notice; it takes the focus, because the save buttons are far below it. */
function Notice({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      role="alert"
      tabIndex={-1}
      className="bg-error/10 text-error rounded-lg p-3 text-sm outline-none"
      ref={ref}
    >
      {children}
    </div>
  );
}

/** What a save answered: a refusal, a notice that the first content was kept, or a lost answer. With `currencyCode`, the amount of a refusal is money in that currency. */
export function DocumentOutcomeNotice({
  outcome,
  path,
  texts,
  currencyCode,
}: {
  outcome: Exclude<DocumentOutcome, null>;
  /** Where a named document opens: `<path>/<id>`. */
  path: string;
  /** The words that depend on the kind of document. */
  texts: { lost: string; kept: string; open: string; refusedLink: string };
  currencyCode?: string;
}) {
  const t = useTranslations("saleForm");
  const te = useTranslations("saleErrors");
  const numberFormat = useNumberFormat();

  if (outcome === "lost") return <Notice>{texts.lost}</Notice>;

  if (outcome.ok) {
    return (
      <Notice>
        {texts.kept}
        <Link href={`${path}/${outcome.id}`} className="ml-1 underline">
          {texts.open}
        </Link>
      </Notice>
    );
  }

  const text = te(outcome.key, {
    amount:
      currencyCode && outcome.amount !== undefined
        ? formatMoney(Number(outcome.amount), currencyCode, { numberFormat })
        : (outcome.amount ?? ""),
    start: outcome.start ?? "",
    end: outcome.end ?? "",
  });
  const message = outcome.field
    ? t("onField", { field: t(`field.${outcome.field}`), message: text })
    : text;
  return (
    <Notice>
      {outcome.line !== undefined
        ? t("onLine", { line: outcome.line, message })
        : message}
      {outcome.documentId && (
        <Link href={`${path}/${outcome.documentId}`} className="ml-1 underline">
          {texts.refusedLink}
        </Link>
      )}
    </Notice>
  );
}
