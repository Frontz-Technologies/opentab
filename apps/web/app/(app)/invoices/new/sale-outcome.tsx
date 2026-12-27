"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import type { SaleOutcome } from "./use-sale-submit";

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

/** Shows what a save of the invoice form answered: a refusal, a notice that the invoice was issued with the first content, or a lost answer. */
export function SaleOutcomeNotice({
  outcome,
}: {
  outcome: Exclude<SaleOutcome, null>;
}) {
  const t = useTranslations("saleForm");
  const te = useTranslations("saleErrors");

  if (outcome === "lost") {
    return <Notice>{t("lostAnswer")}</Notice>;
  }

  if (outcome.ok) {
    return (
      <Notice>
        {t("firstContentKept")}
        <Link href={`/invoices/${outcome.id}`} className="ml-1 underline">
          {t("openInvoice")}
        </Link>
      </Notice>
    );
  }

  const text = te(outcome.key, { amount: outcome.amount ?? "" });
  const message = outcome.field
    ? t("onField", { field: t(`field.${outcome.field}`), message: text })
    : text;
  return (
    <Notice>
      {outcome.line !== undefined
        ? t("onLine", { line: outcome.line, message })
        : message}
      {outcome.documentId && (
        <Link
          href={`/invoices/${outcome.documentId}`}
          className="ml-1 underline"
        >
          {t("openDraft")}
        </Link>
      )}
    </Notice>
  );
}
