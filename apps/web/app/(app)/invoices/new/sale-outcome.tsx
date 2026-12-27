"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import type { SaleOutcome } from "./use-sale-submit";

/** Shows what a save of the invoice form answered: a refusal, a notice that the invoice was issued with the first content, or a lost answer. */
export function SaleOutcomeNotice({
  outcome,
}: {
  outcome: Exclude<SaleOutcome, null>;
}) {
  const t = useTranslations("saleForm");
  const te = useTranslations("saleErrors");

  if (outcome === "lost") {
    return (
      <div
        role="alert"
        className="bg-error/10 text-error rounded-lg p-3 text-sm"
      >
        {t("lostAnswer")}
      </div>
    );
  }

  if (outcome.ok) {
    return (
      <div
        role="alert"
        className="bg-error/10 text-error rounded-lg p-3 text-sm"
      >
        {t("firstContentKept")}
        <Link href={`/invoices/${outcome.id}`} className="ml-1 underline">
          {t("openInvoice")}
        </Link>
      </div>
    );
  }

  const text = te(outcome.key, { amount: outcome.amount ?? "" });
  const message = outcome.field
    ? t("onField", { field: t(`field.${outcome.field}`), message: text })
    : text;
  return (
    <div role="alert" className="bg-error/10 text-error rounded-lg p-3 text-sm">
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
    </div>
  );
}
