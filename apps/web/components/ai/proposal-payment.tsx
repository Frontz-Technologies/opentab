"use client";

import { useTranslations } from "next-intl";
import { formatted, type Ctx } from "./proposal-fields";
import { showInvisible } from "./show-invisible";
import type { CardModel, Prim } from "./proposal-model";

/**
 * For a new expense: whether approving records money as paid, how much and on
 * which day. Read from the stored change, which is what the approval runs.
 */
export function ProposalPayment({ card, ctx }: { card: CardModel; ctx: Ctx }) {
  const t = useTranslations("ai.proposal.payment");
  if (card.entity !== "bill" || card.operation !== "create") return null;
  const after = (key: string): Prim => card.diff[key]?.after ?? null;
  const day = after("paidOn");
  const shown = (field: string, value: Prim) =>
    formatted(field, String(value), ctx) ?? String(value);
  return (
    <p className="mt-3 text-sm font-medium text-on-surface">
      {day === null
        ? t("none")
        : // The whole sentence: an amount or currency no one could format is in it.
          showInvisible(
            t("recorded", {
              amount: shown("paidTotal", after("paidTotal")),
              currency: String(after("currency")),
              date: shown("paidOn", day),
            }),
          )}
    </p>
  );
}
