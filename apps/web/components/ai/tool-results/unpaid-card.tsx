"use client";

import type { z } from "zod";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { formatMoney } from "@/lib/currency";
import { useNumberFormat } from "@/components/providers/number-format-provider";
import { ToolBarRows } from "./bar-rows";
import { CardShell } from "./card-shell";
import { labelOrFallback, safeHref } from "./labels";
import type { unpaidView } from "./views";

const SHOWN_ROWS = 5;

export function UnpaidCard({ data }: { data: z.output<typeof unpaidView> }) {
  const t = useTranslations("ai.tool.card");
  const format = useFormatter();
  const numberFormat = useNumberFormat();
  const { currency } = data.meta;
  const money = (v: number) => formatMoney(v, currency, { numberFormat });
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const rows = data.invoices.slice(0, SHOWN_ROWS);
  const hidden = data.totals.count - rows.length;
  const buckets = data.ageing
    .filter((a) => a.count > 0 && t.has(`unpaid.bucket.${a.bucket}`))
    .map((a) => ({
      label: t(`unpaid.bucket.${a.bucket}`),
      value: a.total,
    }));

  return (
    <CardShell title={t("unpaid.title")} meta={data.meta}>
      <div>
        <p className="text-xs text-on-surface/60">
          {t("unpaid.asOf", { date: day(data.meta.asOfDate) })}
        </p>
        <p className="text-lg font-semibold tabular-nums text-on-surface @sm:text-2xl">
          {money(data.totals.outstanding)}
        </p>
        <p className="text-xs text-on-surface/60">
          {t("unpaid.summary", {
            count: data.totals.count,
            overdue: money(data.totals.overdue),
            overdueCount: data.totals.overdueCount,
          })}
        </p>
      </div>
      <ToolBarRows wrapLabels currency={currency} data={buckets} />
      <ul className="space-y-2">
        {rows.map((r) => {
          const href = safeHref({ type: "invoice", id: r.id });
          const name = labelOrFallback(r.number, t("noNumber"));
          return (
            <li key={r.id} className="flex justify-between gap-3 text-xs">
              <span className="min-w-0">
                {href ? (
                  <Link
                    href={href}
                    className="break-all text-primary hover:underline"
                  >
                    {name}
                  </Link>
                ) : (
                  name
                )}
                <span className="block break-words text-on-surface/60 [unicode-bidi:isolate]">
                  {labelOrFallback(r.client, t("unnamedClient"))}
                </span>
                <span className="block text-on-surface/60">
                  {r.dueDate
                    ? t("unpaid.due", {
                        date: format.dateTime(
                          new Date(`${r.dueDate}T00:00:00Z`),
                          { dateStyle: "medium", timeZone: "UTC" },
                        ),
                      })
                    : t("unpaid.noDue")}
                </span>
              </span>
              <span className="shrink-0 font-medium">{money(r.balance)}</span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <p className="text-xs text-on-surface/60">
          {t("unpaid.more", { count: hidden })}
        </p>
      ) : null}
    </CardShell>
  );
}
