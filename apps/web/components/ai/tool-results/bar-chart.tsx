"use client";

import {
  Bar,
  BarChart,
  LabelList,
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
  /** Bars run left to right with a value label (names), else columns (months). */
  horizontal?: boolean;
  /** What the chart shows, for screen readers. */
  title: string;
};

const ROW_HEIGHT = 32;
const COLUMN_HEIGHT = 180;

/** Non-breaking spaces keep a value label (the "fr" format) on one line. */
function noWrap(s: string): string {
  return s.replace(/\s/g, "\u00a0");
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The one bar chart of the result cards. `initialDimension` makes it render
 * before the browser has measured the container (and in tests).
 */
export function ToolBarChart({
  data,
  currency,
  horizontal = false,
  title,
}: ToolBarChartProps) {
  const theme = useChartTheme();
  const numberFormat = useNumberFormat();
  if (data.length === 0) return null;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
  const height = horizontal
    ? Math.max(ROW_HEIGHT * 2, data.length * ROW_HEIGHT)
    : COLUMN_HEIGHT;
  const tick = { fill: theme.tickText, fontSize: 11 };

  return (
    <div role="img" aria-label={title} data-testid="tool-bar-chart">
      <ResponsiveContainer
        width="100%"
        height={height}
        initialDimension={{ width: 320, height }}
      >
        <BarChart
          data={data}
          layout={horizontal ? "vertical" : "horizontal"}
          margin={{ top: 4, right: horizontal ? 88 : 4, bottom: 0, left: 0 }}
        >
          <XAxis
            type={horizontal ? "number" : "category"}
            dataKey={horizontal ? undefined : "label"}
            hide={horizontal}
            tick={tick}
            axisLine={false}
            tickLine={false}
            interval={horizontal ? undefined : "preserveStartEnd"}
          />
          <YAxis
            type={horizontal ? "category" : "number"}
            dataKey={horizontal ? "label" : undefined}
            hide={!horizontal}
            width={horizontal ? 104 : undefined}
            tickFormatter={
              horizontal ? (v: string) => truncate(v, 12) : undefined
            }
            tick={tick}
            axisLine={false}
            tickLine={false}
          />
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
            fill={theme.primary}
            radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]}
            isAnimationActive={false}
          >
            {horizontal ? (
              <LabelList
                dataKey="value"
                position="right"
                formatter={(v: unknown) => noWrap(money(Number(v)))}
                fill={theme.tickText}
                fontSize={11}
              />
            ) : null}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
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
