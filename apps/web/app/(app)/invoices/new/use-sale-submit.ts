"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createAndPublishCredit,
  createAndPublishSale,
  createCreditDraft,
  createQuote,
  createSaleDraft,
  type SaleFormResult,
} from "../sale-form-actions";
import { SALE_SCREENS, type SaleKind } from "../sale-screen";
import type {
  CreditFormValues,
  QuoteFormValues,
  SaleFormValues,
} from "@/lib/entities";

/** What the form shows after a save that did not open the document: a refusal, a notice that it was issued with the first content, or a lost answer. */
export type SaleOutcome = SaleFormResult | "lost" | null;

type Action = (
  values: SaleFormValues | CreditFormValues | QuoteFormValues,
) => Promise<SaleFormResult>;

/** The two actions per kind. The pair is built inside save, so a test that mocks only the sale actions never touches the credit exports. */
const ACTION_PAIRS: Record<SaleKind, (publish: boolean) => Action> = {
  invoice: (publish) => (publish ? createAndPublishSale : createSaleDraft),
  credit_note: (publish) =>
    publish ? createAndPublishCredit : createCreditDraft,
  quote: () => createQuote,
};

export function useSaleSubmit(kind: SaleKind = "invoice") {
  const router = useRouter();
  const [outcome, setOutcome] = useState<SaleOutcome>(null);
  const [pending, start] = useTransition();
  // The content of every send. A kept answer on a resend of the same content
  // opens the document: nothing the user sees can have changed since.
  const sent = useRef(new Set<string>());
  const save = (
    publish: boolean,
    values: SaleFormValues | CreditFormValues | QuoteFormValues,
  ) => {
    setOutcome(null);
    start(async () => {
      const key = JSON.stringify(values);
      const repeat = sent.current.has(key);
      sent.current.add(key);
      let r: SaleFormResult;
      try {
        r = await ACTION_PAIRS[kind](publish)(values);
      } catch {
        setOutcome("lost");
        return;
      }
      // The card shows the new left to credit; what the user typed stays.
      if (!r.ok && r.key === "overCredit") router.refresh();
      if (
        r.ok &&
        (!r.firstContentKept || (repeat && sent.current.size === 1))
      ) {
        router.push(`${SALE_SCREENS[kind].path}/${r.id}`);
        return;
      }
      setOutcome(r);
    });
  };
  return { save, pending, outcome };
}
