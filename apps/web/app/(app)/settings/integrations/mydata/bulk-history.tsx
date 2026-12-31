"use client";

import { useRef, useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { getBatchInvoices } from "./sync-actions";

const PAGE_SIZE = 50;

export interface BatchRow {
  batchId: string;
  createdAt: string;
  by: string | null;
  cutoff: string;
  count: number;
  total: string;
  currency: string | null;
}

interface Loaded {
  batchId: string;
  rows: {
    id: string;
    number: string | null;
    client: string;
    total: string;
    currency: string;
  }[];
  total: number;
  page: number;
}

/** The latest bulk changes, with the invoices of one batch on demand. */
export function BulkHistory({
  batches,
  currency,
}: {
  batches: BatchRow[];
  currency: string;
}) {
  const t = useTranslations("integrations.mydata.markPaid.history");
  const format = useFormatter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState<string | null>(null);
  // The batch that is open now: a late answer for another one is dropped.
  const openRef = useRef<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);

  const money = (value: string, code: string) =>
    format.number(Number(value), { style: "currency", currency: code });
  // A 10-character value is a date without a time zone; longer is a timestamp.
  const day = (value: string) =>
    Number.isNaN(new Date(value).getTime())
      ? "-"
      : format.dateTime(
          new Date(value.length === 10 ? `${value}T00:00:00Z` : value),
          {
            dateStyle: "medium",
            timeZone: value.length === 10 ? "UTC" : undefined,
          },
        );

  function load(batchId: string, page: number) {
    startTransition(async () => {
      const result = await getBatchInvoices({ batchId, page }).catch(
        () => null,
      );
      if (openRef.current !== batchId) return;
      if (result?.ok) {
        setFailed(false);
        setLoaded({
          batchId,
          rows: result.data.invoices,
          total: result.data.total,
          page,
        });
      } else {
        setFailed(true);
      }
    });
  }

  function toggle(batchId: string) {
    if (open === batchId) {
      openRef.current = null;
      setOpen(null);
      return;
    }
    openRef.current = batchId;
    setOpen(batchId);
    setLoaded(null);
    setFailed(false);
    load(batchId, 1);
  }

  const current = loaded?.batchId === open ? loaded : null;
  const pages = current ? Math.max(1, Math.ceil(current.total / PAGE_SIZE)) : 1;

  return (
    <section
      aria-labelledby="bulk-history-title"
      className="bg-surface-container rounded-xl p-6 space-y-4"
      data-testid="bulk-history"
    >
      <h3
        id="bulk-history-title"
        className="font-headline text-lg font-semibold text-on-surface"
      >
        {t("title")}
      </h3>
      {batches.length === 0 && (
        <p className="text-sm text-on-surface/70">{t("empty")}</p>
      )}
      <ul className="space-y-3">
        {batches.map((b) => (
          <li key={b.batchId} className="space-y-2">
            <p className="text-sm text-on-surface">
              {t("row", {
                date: day(b.createdAt),
                who: b.by ?? t("unknownUser"),
                count: b.count,
                cutoff: day(b.cutoff),
                total: money(b.total, b.currency ?? currency),
              })}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-expanded={open === b.batchId}
              onClick={() => toggle(b.batchId)}
            >
              {open === b.batchId ? t("hide") : t("show")}
            </Button>
            {open === b.batchId && (
              <div className="space-y-2" data-testid="bulk-batch-invoices">
                {failed && (
                  <p role="alert" className="text-sm text-error">
                    {t("failed")}
                  </p>
                )}
                {!current && !failed && (
                  <p className="text-sm text-on-surface/60">{t("loading")}</p>
                )}
                {current && (
                  <>
                    <ul className="divide-y divide-outline-variant text-sm">
                      {current.rows.map((r) => (
                        <li
                          key={r.id}
                          className="flex justify-between gap-4 py-1"
                        >
                          <span className="min-w-0 truncate">
                            {r.number ?? t("noNumber")} · {r.client}
                          </span>
                          <span className="tabular-nums">
                            {money(r.total, r.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {pages > 1 && (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pending || current.page <= 1}
                          onClick={() => load(b.batchId, current.page - 1)}
                        >
                          {t("previous")}
                        </Button>
                        <span className="text-xs text-on-surface/60">
                          {t("page", { page: current.page, pages })}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={pending || current.page >= pages}
                          onClick={() => load(b.batchId, current.page + 1)}
                        >
                          {t("next")}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
