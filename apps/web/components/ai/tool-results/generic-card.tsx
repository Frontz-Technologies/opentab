"use client";

import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { CardShell } from "./card-shell";
import type { Cell, GenericCard as GenericData, Text } from "./generic-views";
import { labelOrFallback } from "./labels";

const SHOWN_ROWS = 10;

/**
 * The card for every tool without a chart: headline figures, a short list of
 * rows, caveats, sources and the last sync. What it shows comes from the
 * tool's view in `generic-views.ts`; it has no per-tool code.
 */
export function GenericToolCard({ data }: { data: GenericData }) {
  const t = useTranslations("ai.tool.card");
  const format = useFormatter();
  const numberFormat = useNumberFormat();

  const cell = (c: Cell) => {
    switch (c.kind) {
      case "money":
        return formatMoney(c.amount, c.currency, { numberFormat });
      case "count":
        return format.number(c.value);
      case "time":
        return format.dateTime(new Date(c.iso), {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: data.meta.timeZone,
        });
      default:
        return c.value;
    }
  };
  const text = (x: Text) => {
    if ("date" in x) {
      return format.dateTime(new Date(`${x.date}T00:00:00Z`), {
        dateStyle: "medium",
        timeZone: "UTC",
      });
    }
    return "t" in x
      ? t.has(x.t)
        ? t(x.t)
        : t("unnamed")
      : labelOrFallback(x.text, t("unnamed"));
  };

  const rows = data.rows.slice(0, SHOWN_ROWS);
  const hidden = (data.totalRows ?? data.rows.length) - rows.length;
  const notes = data.notes
    .map((n) =>
      t.has(n.key) ? t(n.key, { count: n.count ?? 0, ...n.values }) : "",
    )
    .filter(Boolean);

  return (
    <CardShell
      title={t(data.title)}
      period={data.period}
      meta={data.meta}
      showBasis={data.showBasis}
      notes={
        notes.length > 0 ? (
          <ul className="space-y-1 text-xs text-on-surface/70">
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        ) : null
      }
    >
      {data.figures.length > 0 ? (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 @md:grid-cols-2 @2xl:grid-cols-3">
          {data.figures.map((f) => (
            <div key={f.label} className="min-w-0">
              <dt className="text-xs text-on-surface/60">{t(f.label)}</dt>
              <dd className="text-lg font-semibold text-on-surface">
                <span className="whitespace-nowrap">{cell(f.cell)}</span>
                {f.estimate ? (
                  <span className="ml-1 text-xs font-normal whitespace-nowrap text-on-surface/60">
                    {t("estimate")}
                  </span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {rows.length > 0 ? (
        <ul className="space-y-2">
          {rows.map((r, i) => {
            const name = text(r.label);
            return (
              <li key={i} className="flex justify-between gap-3 text-xs">
                <span className="min-w-0">
                  {r.href ? (
                    <Link
                      href={r.href}
                      className="break-words text-primary hover:underline"
                    >
                      {name}
                    </Link>
                  ) : (
                    <span className="break-words">{name}</span>
                  )}
                  <span className="block break-words text-on-surface/60 [unicode-bidi:isolate]">
                    {r.detail.map(text).filter(Boolean).join(" · ")}
                  </span>
                </span>
                {r.cell ? (
                  <span className="shrink-0 font-medium">{cell(r.cell)}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidden > 0 ? (
        <p className="text-xs text-on-surface/60">
          {t("more", { count: hidden })}
        </p>
      ) : null}
    </CardShell>
  );
}
