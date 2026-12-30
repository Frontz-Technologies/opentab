"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatMoney } from "@/lib/currency";
import { SALE_SCREENS, type SaleKind } from "../sale-screen";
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

/** Shows what a save of the sale form (invoice or credit note) answered: a refusal, a notice that it was issued with the first content, or a lost answer. With `currencyCode`, the amount of a refusal is money in that currency. */
export function SaleOutcomeNotice({
  outcome,
  kind = "invoice",
  currencyCode,
}: {
  outcome: Exclude<SaleOutcome, null>;
  kind?: SaleKind;
  currencyCode?: string;
}) {
  const t = useTranslations("saleForm");
  const te = useTranslations("saleErrors");
  const numberFormat = useNumberFormat();
  const credit = kind === "credit_note";
  const base = SALE_SCREENS[kind].path;

  if (outcome === "lost") {
    return <Notice>{t(credit ? "lostAnswerCredit" : "lostAnswer")}</Notice>;
  }

  if (outcome.ok) {
    return (
      <Notice>
        {t(credit ? "firstContentKeptCredit" : "firstContentKept")}
        <Link href={`${base}/${outcome.id}`} className="ml-1 underline">
          {t(credit ? "openCredit" : "openInvoice")}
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
        <Link href={`${base}/${outcome.documentId}`} className="ml-1 underline">
          {t("openDraft")}
        </Link>
      )}
    </Notice>
  );
}
