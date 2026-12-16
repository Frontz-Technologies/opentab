"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { labelOrFallback, safeHref } from "./labels";
import type { CardMeta } from "./views";

type CardShellProps = {
  title: string;
  /** Inclusive dates the figures cover. */
  period?: { start: string; end: string };
  meta: CardMeta;
  /** Show the "amounts exclude VAT, by issue date" line. Default true. */
  showBasis?: boolean;
  /** Extra notes of this card, shown above the caveats and the footer. */
  notes?: ReactNode;
  children: ReactNode;
};

const SOURCE_FALLBACK_KEY = {
  invoice: "noNumber",
  contact: "unnamedClient",
} as const;

/**
 * Frame every result card shares: title, period, basis, the figures
 * (children), then the source count and the last sync. Which cards exist
 * is decided in `index.tsx`; a card only fills in the figures.
 */
export function CardShell({
  title,
  period,
  meta,
  showBasis = true,
  notes,
  children,
}: CardShellProps) {
  const t = useTranslations("ai.tool.card");
  const format = useFormatter();
  const day = (iso: string) =>
    format.dateTime(new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });
  const amounts = `amounts.${meta.basis.amounts}`;
  const field = `dateField.${meta.basis.dateField}`;
  const basis =
    showBasis && t.has(amounts) && t.has(field)
      ? t("basis", { amounts: t(amounts), field: t(field) })
      : null;
  const caveats = meta.caveats.map((c) =>
    t.has(`caveat.${c.code}`) ? t(`caveat.${c.code}`) : c.text,
  );
  const linked = meta.sources.flatMap((s) => {
    const href = safeHref(s);
    return href ? [{ href, id: s.id, type: s.type, label: s.label }] : [];
  });

  return (
    <section
      className="@container space-y-3 rounded-2xl border border-on-surface/10 bg-surface-container-high px-4 py-3 [overflow-wrap:normal]"
      data-testid="tool-card"
    >
      <header>
        <h3 className="text-sm font-medium text-on-surface">{title}</h3>
        <p className="text-xs text-on-surface/60">
          {[period && `${day(period.start)} – ${day(period.end)}`, basis]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </header>
      {children}
      {notes}
      {caveats.length > 0 ? (
        <ul className="space-y-1 text-xs text-on-surface/70">
          {caveats.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      ) : null}
      <footer className="space-y-1 border-t border-on-surface/10 pt-2 text-xs text-on-surface/60">
        {linked.length > 0 ? (
          <details>
            <summary className="cursor-pointer">
              {t("source", { count: meta.sourceCount })}
            </summary>
            <ul className="mt-1 space-y-0.5">
              {linked.map((s) => (
                <li key={s.id}>
                  <Link href={s.href} className="text-primary hover:underline">
                    {labelOrFallback(
                      s.label,
                      t(
                        SOURCE_FALLBACK_KEY[
                          s.type as keyof typeof SOURCE_FALLBACK_KEY
                        ] ?? "noNumber",
                      ),
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        ) : (
          <p>{t("source", { count: meta.sourceCount })}</p>
        )}
        <p>
          {meta.lastSynced
            ? t("lastSynced", {
                time: format.dateTime(new Date(meta.lastSynced), {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: meta.timeZone,
                }),
              })
            : t("noSync")}
        </p>
      </footer>
    </section>
  );
}
