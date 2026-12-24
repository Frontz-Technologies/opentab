"use client";

import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts";
import { useTranslations } from "next-intl";
import { useChartTheme } from "@/hooks/use-chart-theme";
import { formatPercent } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { useChartMoney } from "./use-chart-money";

interface ClientData {
  displayName: string;
  total: number;
  /** Percent of the revenue of the clients with positive net revenue; null when none. */
  share: number | null;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
}

function CustomTooltip({
  active,
  payload,
  formatCurrency,
}: {
  active?: boolean;
  payload?: Array<{ payload: ClientData }>;
  formatCurrency: (n: number) => string;
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-surface-container rounded-lg border border-outline-variant/20 p-3 shadow-lg">
      <p className="text-sm font-medium text-on-surface">{d.displayName}</p>
      <p className="text-xs text-on-surface-variant">
        {formatCurrency(d.total)}
      </p>
    </div>
  );
}

export function RevenueByClientBar({
  data: rawData,
  currency,
}: {
  data: ClientData[];
  currency: string;
}) {
  const t = useTranslations("reports");
  const data = rawData.map((d) => ({
    ...d,
    displayName: d.displayName || t("unnamedClient"),
  }));
  const theme = useChartTheme();
  const { full: formatCurrency, axis: formatAxis } = useChartMoney(currency);
  const numberFormat = useNumberFormat();
  if (!data.length) return null;
  const height = Math.max(200, data.length * 40);
  // Mirrors ExpenseCategoryDonut so the two dashboard cards line up.
  return (
    <div>
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} layout="vertical" margin={{ left: 10 }}>
          <XAxis
            type="number"
            tickFormatter={formatAxis}
            tick={{ fill: theme.tickText, fontSize: 12 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            type="category"
            dataKey="displayName"
            width={120}
            tickFormatter={(v: string) => truncate(v, 16)}
            tick={{ fill: theme.tickText, fontSize: 12 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            content={<CustomTooltip formatCurrency={formatCurrency} />}
          />
          <Bar dataKey="total" fill={theme.primary} radius={[0, 4, 4, 0]} />
        </BarChart>
      </ResponsiveContainer>
      <div className="flex flex-wrap gap-3 justify-center mt-2">
        {[...data]
          .sort((a, b) => b.total - a.total)
          .map((d) => {
            const pct = d.share;
            return (
              <div key={d.displayName} className="flex items-center gap-1.5">
                <span
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: theme.primary }}
                />
                <span className="text-xs text-on-surface-variant">
                  {d.displayName} {formatCurrency(d.total)}
                  {pct !== null
                    ? ` (${formatPercent(pct, numberFormat)}%)`
                    : null}
                </span>
              </div>
            );
          })}
      </div>
    </div>
  );
}
