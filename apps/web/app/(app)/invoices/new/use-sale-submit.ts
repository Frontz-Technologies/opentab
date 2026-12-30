"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createAndPublishCredit,
  createAndPublishSale,
  createCreditDraft,
  createSaleDraft,
  type SaleFormResult,
} from "../sale-form-actions";
import { SALE_SCREENS, type SaleKind } from "../sale-screen";
import type { CreditFormValues, SaleFormValues } from "@/lib/entities";

/** What the form shows after a save that did not open the document: a refusal, a notice that it was issued with the first content, or a lost answer. */
export type SaleOutcome = SaleFormResult | "lost" | null;

type Action = (
  values: SaleFormValues | CreditFormValues,
) => Promise<SaleFormResult>;

/** The two actions per kind. The pair is built inside save, so a test that mocks only the sale actions never touches the credit exports. */
const ACTION_PAIRS: Record<SaleKind, (publish: boolean) => Action> = {
  invoice: (publish) => (publish ? createAndPublishSale : createSaleDraft),
  credit_note: (publish) =>
    publish ? createAndPublishCredit : createCreditDraft,
};

export function useSaleSubmit(kind: SaleKind = "invoice") {
  const router = useRouter();
  const [outcome, setOutcome] = useState<SaleOutcome>(null);
  const [pending, start] = useTransition();
  const save = (
    publish: boolean,
    values: SaleFormValues | CreditFormValues,
  ) => {
    setOutcome(null);
    start(async () => {
      let r: SaleFormResult;
      try {
        r = await ACTION_PAIRS[kind](publish)(values);
      } catch {
        setOutcome("lost");
        return;
      }
      if (r.ok && !r.firstContentKept) {
        router.push(`${SALE_SCREENS[kind].path}/${r.id}`);
        return;
      }
      setOutcome(r);
    });
  };
  return { save, pending, outcome };
}
