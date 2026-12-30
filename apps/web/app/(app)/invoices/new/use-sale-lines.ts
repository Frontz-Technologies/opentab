"use client";

import { useMemo, useState } from "react";
import type { LineItem } from "@/components/invoicing/line-items-builder";
import { saleFormFigures } from "@/lib/entities";
import type { ExemptionChoice } from "./sale-exemption-field";
import { exemptionMissing } from "./sale-form-values";

export interface SaleStart {
  items: LineItem[];
  exemptions: Record<string, ExemptionChoice>;
  inclusive: boolean;
}

/** The sale lines state: items, exemptions and tax handling, with the figures the form shows and whether a reason is still missing. */
export function useSaleLines(currencyCode: string, start?: SaleStart) {
  const [items, setItems] = useState<LineItem[]>(start?.items ?? []);
  const [exemptions, setExemptions] = useState<Record<string, ExemptionChoice>>(
    start?.exemptions ?? {},
  );
  const [inclusive, setInclusive] = useState(start?.inclusive ?? false);

  const figures = saleFormFigures(items, inclusive, currencyCode);
  const shownItems = useMemo(
    () => items.map((item, i) => ({ ...item, ...figures.lines[i] })),
    [items, figures],
  );
  const reasonMissing = useMemo(
    () => items.some((i) => exemptionMissing(i, exemptions)),
    [items, exemptions],
  );

  function setExemption(id: string, choice: ExemptionChoice) {
    setExemptions((prev) => ({ ...prev, [id]: choice }));
  }

  return {
    items,
    setItems,
    shownItems,
    exemptions,
    setExemption,
    inclusive,
    setInclusive,
    figures,
    reasonMissing,
  };
}
