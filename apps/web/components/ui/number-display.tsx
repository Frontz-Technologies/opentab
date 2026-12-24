"use client";

import { useNumberFormat } from "@/components/providers/number-format-provider";
import { formatDecimal } from "@/lib/currency";

export function NumberDisplay({ value }: { value: number | string }) {
  const n = typeof value === "number" ? value : parseFloat(value);
  const fmt = useNumberFormat();
  return <>{Number.isFinite(n) ? formatDecimal(n, fmt) : "—"}</>;
}
