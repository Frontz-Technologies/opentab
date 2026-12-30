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

/** The saleForm texts of a lost answer, a kept save and the link, per kind. */
const KIND_TEXTS: Record<
  SaleKind,
  { lost: string; kept: string; open: string }
> = {
  invoice: {
    lost: "lostAnswer",
    kept: "firstContentKept",
    open: "openInvoice",
  },
  credit_note: {
    lost: "lostAnswerCredit",
    kept: "firstContentKeptCredit",
    open: "openCredit",
  },
  quote: {
    lost: "lostAnswerQuote",
    kept: "firstContentKeptQuote",
    open: "openQuote",
  },
};

/** Shows what a save of the sale form (invoice, credit note or quote) answered: a refusal, a notice that it was issued with the first content, or a lost answer. With `currencyCode`, the amount of a refusal is money in that currency. */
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
  const texts = KIND_TEXTS[kind];
  const base = SALE_SCREENS[kind].path;

  if (outcome === "lost") {
    return <Notice>{t(texts.lost)}</Notice>;
  }

  if (outcome.ok) {
    return (
      <Notice>
        {t(texts.kept)}
        <Link href={`${base}/${outcome.id}`} className="ml-1 underline">
          {t(texts.open)}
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
