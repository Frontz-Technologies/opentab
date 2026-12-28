"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createAndPublishSale,
  createSaleDraft,
  type SaleFormResult,
} from "../sale-form-actions";
import type { SaleFormValues } from "@/lib/entities";

/** What the form shows after a save that did not open the invoice: a refusal, a notice that the invoice was issued with the first content, or a lost answer. */
export type SaleOutcome = SaleFormResult | "lost" | null;

export function useSaleSubmit() {
  const router = useRouter();
  const [outcome, setOutcome] = useState<SaleOutcome>(null);
  const [pending, start] = useTransition();
  const save = (publish: boolean, values: SaleFormValues) => {
    setOutcome(null);
    start(async () => {
      let r: SaleFormResult;
      try {
        r = await (publish ? createAndPublishSale : createSaleDraft)(values);
      } catch {
        setOutcome("lost");
        return;
      }
      if (r.ok && !r.firstContentKept) {
        router.push(`/invoices/${r.id}`);
        return;
      }
      setOutcome(r);
    });
  };
  return { save, pending, outcome };
}
