"use client";

import type { z } from "zod";
import { useTranslations } from "next-intl";
import { formatMoney } from "@/lib/validation/money";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarChart } from "./bar-chart";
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
  if (data.otherTotal > 0) {
    rows.push({ label: t("clients.other"), value: data.otherTotal });
  }

  return (
    <CardShell title={t("clients.title")} period={data.period} meta={data.meta}>
      <p className="text-2xl font-semibold text-on-surface">
        {formatMoney(data.total, currency, numberFormat)}
      </p>
      {data.top1Share !== null && data.top3Share !== null ? (
        <p className="text-xs text-on-surface/70">
          {t("clients.shares", { top1: data.top1Share, top3: data.top3Share })}
        </p>
      ) : null}
      <ToolBarChart
        horizontal
        title={t("clients.title")}
        currency={currency}
        data={rows}
      />
    </CardShell>
  );
}
