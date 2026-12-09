"use client";

import type { z } from "zod";
import { useTranslations } from "next-intl";
import { formatMoney, formatPercent } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarRows } from "./bar-rows";
import { CardShell } from "./card-shell";
import { labelOrFallback } from "./labels";
import type { clientsView } from "./views";

export function ClientsCard({ data }: { data: z.output<typeof clientsView> }) {
  const t = useTranslations("ai.tool.card");
  const numberFormat = useNumberFormat();
  const { currency } = data.meta;
  const rows = data.clients.map((c) => ({
    label: labelOrFallback(c.name, t("unnamedClient")),
    value: c.total,
  }));
  if (data.otherTotal !== 0) {
    rows.push({ label: t("clients.other"), value: data.otherTotal });
  }

  return (
    <CardShell title={t("clients.title")} period={data.period} meta={data.meta}>
      <p className="text-lg font-semibold tabular-nums text-on-surface sm:text-2xl">
        {formatMoney(data.total, currency, { numberFormat })}
      </p>
      {data.top1Share !== null && data.top3Share !== null ? (
        <p className="text-xs text-on-surface/70">
          {t("clients.shares", {
            top1: formatPercent(data.top1Share, numberFormat),
            top3: formatPercent(data.top3Share, numberFormat),
          })}
        </p>
      ) : null}
      <ToolBarRows currency={currency} data={rows} />
    </CardShell>
  );
}
