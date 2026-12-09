"use client";

import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import type { BarDatum } from "./bar-chart";

/** Non-breaking spaces keep a value (the "fr" format) on one line. */
function noWrap(s: string): string {
  return s.replace(/\s/g, " ");
}

/** Bar width in percent: abs(value) against the largest abs(value). */
function barPercent(value: number, max: number): number {
  if (max === 0 || value === 0) return 0;
  return Math.min(100, (Math.abs(value) / max) * 100);
}

/**
 * Ranked rows for names (clients, ageing buckets, categories): the name and
 * the value on one line, a thin bar under it. Plain HTML, so a long name
 * truncates and a long value never gets cut.
 */
export function ToolBarRows({
  data,
  currency,
  wrapLabels = false,
}: {
  data: BarDatum[];
  currency: string;
  /** Let a fixed label (an ageing bucket) wrap instead of cutting it. */
  wrapLabels?: boolean;
}) {
  const numberFormat = useNumberFormat();
  if (data.length === 0) return null;
  const max = Math.max(...data.map((d) => Math.abs(d.value)));

  return (
    <ul className="space-y-2" data-testid="tool-bar-rows">
      {data.map((d, i) => {
        const negative = d.value < 0;
        return (
          <li key={i} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span
                className={`min-w-0 text-on-surface/80 [unicode-bidi:isolate] ${wrapLabels ? "break-words" : "truncate"}`}
                title={d.label}
              >
                {d.label}
              </span>
              <span
                className={`shrink-0 whitespace-nowrap font-medium tabular-nums ${negative ? "text-error" : "text-on-surface"}`}
              >
                {noWrap(formatMoney(d.value, currency, { numberFormat }))}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-on-surface/10" aria-hidden>
              <div
                data-testid="tool-bar-fill"
                className={`h-full rounded-full ${negative ? "bg-error" : "bg-primary"}`}
                style={{ width: `${barPercent(d.value, max)}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
