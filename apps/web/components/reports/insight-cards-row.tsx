"use client";

import type { InsightCard } from "@/lib/reports/insights/types";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { formatMoney, formatPercent } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { IconByName } from "@/components/icons/icon-by-name";

// risk maps to tertiary so the warning token stays reserved for chip-level
// partial/paused surfaces.
const borderByType: Record<InsightCard["type"], string> = {
  success: "border-primary/30",
  info: "border-outline-variant/40",
  risk: "border-tertiary/30",
};

export function InsightCardsRow({ insights }: { insights: InsightCard[] }) {
  const t = useTranslations("dashboard.insights");
  const numberFormat = useNumberFormat();
  if (!insights.length) return <></>;
  return (
    // 240 px minimum keeps card content legible.
    <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
      {insights.map((card) => {
        const values = {
          ...card.values,
          ...Object.fromEntries(
            Object.entries(card.percent ?? {}).map(([name, p]) => [
              name,
              formatPercent(p, numberFormat),
            ]),
          ),
          ...Object.fromEntries(
            Object.entries(card.money ?? {}).map(([name, m]) => [
              name,
              formatMoney(m.amount, m.currency, { numberFormat }),
            ]),
          ),
        };
        return (
          <div
            key={card.id}
            data-testid="insight-card"
            className={`bg-surface-container-low/60 backdrop-blur-sm rounded-2xl p-4 border ${borderByType[card.type]}`}
          >
            <div className="flex items-center gap-2 mb-2">
              <IconByName
                name={card.icon}
                className="h-[18px] w-[18px] text-on-surface-variant"
              />
              <p className="font-bold text-sm text-on-surface">
                {t(card.titleKey, values)}
              </p>
            </div>
            <p className="text-sm text-on-surface-variant">
              {t(card.descriptionKey, values)}
            </p>
            {card.action && (
              <Link
                href={card.action.href}
                className="text-xs text-primary hover:underline mt-2 inline-block"
              >
                {t(card.action.labelKey, values)}
              </Link>
            )}
          </div>
        );
      })}
    </div>
  );
}
