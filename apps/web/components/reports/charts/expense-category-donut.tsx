"use client";

import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from "recharts";
import { useTranslations } from "next-intl";
import { useChartTheme } from "@/hooks/use-chart-theme";
import { useChartMoney } from "./use-chart-money";
import { useCategoryLabel } from "../use-category-label";

interface CategoryData {
  categoryId: string;
  category: string;
  total: number;
  percentage: number;
}

function CustomTooltip({
  active,
  payload,
  formatCurrency,
}: {
  active?: boolean;
  payload?: Array<{ payload: CategoryData }>;
  formatCurrency: (n: number) => string;
}) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="bg-surface-container rounded-lg border border-outline-variant/20 p-3 shadow-lg">
      <p className="text-sm font-medium text-on-surface">{d.category}</p>
      <p className="text-xs text-on-surface-variant">
        {formatCurrency(d.total)} ({d.percentage}%)
      </p>
    </div>
  );
}

export function ExpenseCategoryDonut({
  data: rawData,
  totalExpenses,
  currency,
}: {
  data: CategoryData[];
  totalExpenses: number;
  currency: string;
}) {
  const t = useTranslations("reports");
  const categoryLabel = useCategoryLabel();
  const data = rawData.map((d) => ({ ...d, category: categoryLabel(d) }));
  const theme = useChartTheme();
  const { full: formatCurrency, axis: short } = useChartMoney(currency);
  if (!data.length) return null;
  const colors = theme.series;
  return (
    <div>
      <div className="relative h-[300px]">
        <ResponsiveContainer width="100%" height={300}>
          <PieChart>
            <Pie
              data={data}
              dataKey="total"
              nameKey="category"
              cx="50%"
              cy="50%"
              innerRadius={60}
              outerRadius={90}
            >
              {data.map((_, i) => (
                <Cell
                  key={i}
                  fill={colors[i % colors.length]}
                  stroke="transparent"
                />
              ))}
            </Pie>
            <Tooltip
              content={<CustomTooltip formatCurrency={formatCurrency} />}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center">
          {/* The ring is 120px wide inside: show the short form, full amount on hover and in the legend. */}
          <p
            data-testid="donut-total"
            title={formatCurrency(totalExpenses)}
            className="max-w-[110px] truncate text-lg font-bold text-on-surface"
          >
            {short(totalExpenses)}
          </p>
          <p className="text-xs text-on-surface-variant">{t("total")}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-3 justify-center mt-2">
        {data
          .sort((a, b) => b.total - a.total)
          .map((d, i) => (
            <div key={d.categoryId} className="flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-full"
                style={{
                  backgroundColor: colors[i % colors.length],
                }}
              />
              <span className="text-xs text-on-surface-variant">
                {d.category} {formatCurrency(d.total)} ({d.percentage}%)
              </span>
            </div>
          ))}
      </div>
    </div>
  );
}
