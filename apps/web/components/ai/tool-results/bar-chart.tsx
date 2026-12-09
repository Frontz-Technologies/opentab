"use client";

import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useChartTheme } from "@/hooks/use-chart-theme";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";

export type BarDatum = { label: string; value: number };

type ToolBarChartProps = {
  data: BarDatum[];
  currency: string;
  /** What the chart shows, for screen readers. */
  title: string;
};

const COLUMN_HEIGHT = 180;

/**
 * The column chart of the result cards (months). Names use `ToolBarRows`.
 * `initialDimension` makes it render before the browser has measured the
 * container (and in tests).
 */
export function ToolBarChart({ data, currency, title }: ToolBarChartProps) {
  const theme = useChartTheme();
  const numberFormat = useNumberFormat();
  if (data.length === 0) return null;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
  const tick = { fill: theme.tickText, fontSize: 11 };

  return (
    <div data-testid="tool-bar-chart">
      <div role="img" aria-label={title}>
        <ResponsiveContainer
          width="100%"
          height={COLUMN_HEIGHT}
          initialDimension={{ width: 320, height: COLUMN_HEIGHT }}
        >
          <BarChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 0, left: 0 }}
          >
            <XAxis
              dataKey="label"
              tick={tick}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis hide tick={tick} axisLine={false} tickLine={false} />
            <Tooltip
              cursor={false}
              formatter={(v) => money(Number(v))}
              contentStyle={{
                fontSize: 12,
                background: "var(--color-surface-container)",
                border: "1px solid var(--color-outline-variant)",
                color: "var(--color-on-surface)",
                borderRadius: 8,
              }}
            />
            <Bar
              dataKey="value"
              name={title}
              fill={theme.primary}
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="sr-only">
        {data.map((d, i) => (
          <li key={i}>
            {d.label}: {money(d.value)}
          </li>
        ))}
      </ul>
    </div>
  );
}
