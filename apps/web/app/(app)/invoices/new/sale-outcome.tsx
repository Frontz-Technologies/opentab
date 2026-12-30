"use client";

import { useTranslations } from "next-intl";
import { DocumentOutcomeNotice } from "@/components/documents/outcome-notice";
import { SALE_SCREENS, type SaleKind } from "../sale-screen";
import type { SaleOutcome } from "./use-sale-submit";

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

/** Shows what a save of the sale form (invoice, credit note or quote) answered. */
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
  const texts = KIND_TEXTS[kind];
  return (
    <DocumentOutcomeNotice
      outcome={outcome}
      path={SALE_SCREENS[kind].path}
      texts={{
        lost: t(texts.lost),
        kept: t(texts.kept),
        open: t(texts.open),
        refusedLink: t("openDraft"),
      }}
      currencyCode={currencyCode}
    />
  );
}
