import type { ReactNode } from "react";
import { ArrowDown, ArrowUp, type LucideIcon } from "lucide-react";

// Safe upper bound for one character of a bold tabular figure, in em.
const EM_PER_CHAR = 0.7;

interface KpiCardProps {
  label: string;
  value: string;
  icon: LucideIcon;
  changePercent: number | null;
  secondary: string;
  /** What the percentage compares with, e.g. "vs same dates last year". */
  comparisonLabel?: string | null;
  /** Length of the longest value in the row: cards in a row share one size. */
  sizeChars?: number;
  variant?: "default" | "hero";
  /** Extra lines under the figures, e.g. when it was last synced. */
  footer?: ReactNode;
}

export function KpiCard({
  label,
  value,
  icon: Icon,
  changePercent,
  secondary,
  comparisonLabel,
  sizeChars = 0,
  variant = "default",
  footer,
}: KpiCardProps) {
  // Largest size per breakpoint; the inline font-size then shrinks the value
  // until it fits the card, whatever the amount or currency symbol.
  const capClass =
    variant === "hero"
      ? "[--cap:1.875rem] sm:[--cap:2.25rem] lg:[--cap:3rem]"
      : "[--cap:1.5rem] sm:[--cap:1.875rem] lg:[--cap:2.25rem]";
  const valueClass = `font-headline text-2xl font-bold text-on-surface leading-none tracking-tight tabular-nums whitespace-nowrap ${capClass}`;

  return (
    <div className="bg-surface-container-low rounded-2xl p-6 min-w-0">
      <div className="flex items-center gap-2 mb-4 min-w-0">
        <Icon className="h-[18px] w-[18px] text-on-surface-variant shrink-0" />
        <p className="font-label text-xs uppercase tracking-widest text-on-surface-variant truncate">
          {label}
        </p>
      </div>
      <div className="@container min-w-0">
        <p
          data-testid="kpi-value"
          className={valueClass}
          style={{
            fontSize: `min(var(--cap), calc(100cqw / ${Math.max(value.length, sizeChars, 1) * EM_PER_CHAR}))`,
          }}
        >
          {value}
        </p>
      </div>
      <div className="flex items-center gap-2 mt-3">
        {changePercent !== null && (
          <span
            className={`text-xs font-label font-medium flex items-center gap-0.5 ${
              changePercent >= 0 ? "text-primary" : "text-tertiary"
            }`}
          >
            {changePercent >= 0 ? (
              <ArrowUp className="h-3.5 w-3.5" />
            ) : (
              <ArrowDown className="h-3.5 w-3.5" />
            )}
            {Math.abs(changePercent).toFixed(1)}%
          </span>
        )}
        <span className="text-xs text-on-surface-variant">{secondary}</span>
      </div>
      {changePercent !== null && comparisonLabel && (
        <p
          data-testid="kpi-comparison"
          className="mt-1 text-xs text-on-surface-variant"
        >
          {comparisonLabel}
        </p>
      )}
      {footer}
    </div>
  );
}
