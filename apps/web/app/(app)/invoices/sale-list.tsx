"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  CheckCircle2,
  HelpCircle,
  Plus,
  ReceiptText,
  RefreshCw,
  SearchX,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import type { SaleRow } from "@/lib/invoicing";
import { saleHref, type SaleChip } from "./sale-params";
import { SALE_COLORS, STATE_KEYS, saleBadge } from "./sale-state";

/** The icon of the copy at the tax authority; a stated MARK is never shown as confirmed. */
function CopyIcon({ word }: { word: string | null | undefined }) {
  const t = useTranslations("invoices");
  const cls = "inline-block h-4 w-4";
  if (!word) return null;
  if (word === "confirmed")
    return (
      <CheckCircle2
        className={`${cls} text-primary`}
        aria-label={t("mydataConfirmed")}
      />
    );
  if (word === "stated")
    return (
      <HelpCircle
        className={`${cls} text-on-surface-variant`}
        aria-label={t("mydataStated")}
      />
    );
  if (word === "cancelled")
    return (
      <XCircle
        className={`${cls} text-on-surface-variant`}
        aria-label={t("mydataCancelled")}
      />
    );
  if (word === "unclear")
    return (
      <HelpCircle
        className={`${cls} text-tertiary`}
        aria-label={t("mydataUnclear")}
      />
    );
  if (["pending", "submitted", "retry_scheduled", "cancelling"].includes(word))
    return (
      <RefreshCw
        className={`${cls} text-on-surface-variant animate-spin`}
        aria-label={t("mydataPending")}
      />
    );
  return (
    <AlertCircle
      className={`${cls} text-tertiary`}
      aria-label={t("mydataFailed")}
    />
  );
}

/** A void invoice whose copy at the tax authority may still be valid: the copy is not gone with the invoice. */
const STILL_AT_AUTHORITY = ["confirmed", "stated", "cancelling", "unclear"];

function StateBadge({
  row,
  today,
  word,
}: {
  row: SaleRow;
  today: string;
  word: string | null | undefined;
}) {
  const t = useTranslations("invoices");
  const badge = saleBadge(row, today);
  const copyStays =
    row.state === "cancelled" && !!word && STILL_AT_AUTHORITY.includes(word);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge className={SALE_COLORS[badge]} variant="outline">
        {t(STATE_KEYS[badge])}
      </Badge>
      {copyStays && (
        <Badge className={SALE_COLORS.overdue} variant="outline">
          {t("copyStillAtAuthority")}
        </Badge>
      )}
      {row.external && <Badge variant="outline">{t("issuedElsewhere")}</Badge>}
    </span>
  );
}

/** What is still open, when that is not the whole total (part paid, part or fully credited). */
function OpenAmount({
  row,
  baseCurrency,
}: {
  row: SaleRow;
  baseCurrency: string;
}) {
  const t = useTranslations("invoices");
  const open = row.state === "published" || row.state === "sent";
  if (!open || Number(row.openBalance) === Number(row.total)) return null;
  return (
    <span
      data-testid="open-balance"
      className="mt-0.5 flex items-center justify-end gap-1 text-xs text-on-surface-variant"
    >
      {t("openAmountLabel")}
      <MoneyWithBase
        amount={row.openBalance}
        currencyCode={row.currencyCode}
        exchangeRate={row.exchangeRate ?? 1}
        baseCurrency={baseCurrency}
      />
    </span>
  );
}

interface Props {
  rows: SaleRow[];
  today: string;
  baseCurrency: string;
  chip: SaleChip;
  q: string;
  canWrite: boolean;
  showMyData: boolean;
  /** The word of the copy at the tax authority, by document id. */
  copyById: Record<string, string | null>;
}

export function SaleList({
  rows,
  today,
  baseCurrency,
  chip,
  q,
  canWrite,
  showMyData,
  copyById,
}: Props) {
  const t = useTranslations("invoices");
  const router = useRouter();
  const [search, setSearch] = useState(q);
  const filters: { key: SaleChip; label: string }[] = [
    { key: "all", label: t("filterAll") },
    { key: "draft", label: t("filterDraft") },
    { key: "open", label: t("filterOpen") },
    { key: "paid", label: t("filterPaid") },
    { key: "overdue", label: t("filterOverdue") },
  ];
  const href = (r: SaleRow) => `/invoices/${r.id}`;
  const th = "px-4 py-3 font-label text-sm text-on-surface/60";

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-3">
        <form
          className="w-full md:flex-1 md:max-w-md"
          onSubmit={(e) => {
            e.preventDefault();
            router.push(saleHref(chip, search.trim()));
          }}
        >
          <Input
            placeholder={t("searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </form>
        <AnimatedFilterBar
          items={filters.map((f) => ({ value: f.key, label: f.label }))}
          value={chip}
          onValueChange={(key) => router.push(saleHref(key, search.trim()))}
        />
      </div>

      {rows.length === 0 ? (
        chip === "all" && !q ? (
          <div className="flex flex-col items-center text-center py-16 px-6">
            <ReceiptText className="h-12 w-12 text-on-surface-variant mb-4" />
            <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
              {t("noInvoices")}
            </h3>
            <p className="text-sm text-on-surface-variant max-w-sm mb-6">
              {t("noInvoicesDescription")}
            </p>
            {canWrite && (
              <Link
                href="/invoices/new"
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
              >
                <Plus className="h-[18px] w-[18px]" />
                {t("addInvoice")}
              </Link>
            )}
          </div>
        ) : (
          <div className="text-center py-12 text-on-surface-variant">
            <SearchX className="h-9 w-9 mx-auto mb-2" />
            <p className="text-sm">{t("noResultsMatch")}</p>
          </div>
        )
      ) : (
        <>
          <div className="hidden md:block">
            <div className="bg-surface-container rounded-xl overflow-hidden">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-on-surface/10">
                    <th className={`text-left ${th}`}>{t("number")}</th>
                    <th className={`text-left ${th}`}>{t("client")}</th>
                    <th className={`text-left ${th}`}>{t("issueDate")}</th>
                    <th className={`text-left ${th}`}>{t("dueDate")}</th>
                    <th className={`text-right ${th}`}>{t("total")}</th>
                    <th className={`text-left ${th}`}>{t("status")}</th>
                    {showMyData && (
                      <th className={`text-center ${th}`}>myDATA</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b border-on-surface/5 hover:bg-surface-container-low transition-colors cursor-pointer"
                      onClick={() => router.push(href(r))}
                    >
                      <td className="px-4 py-3">
                        <Link
                          href={href(r)}
                          className="text-on-surface hover:text-primary transition-colors font-medium font-mono text-sm"
                        >
                          {r.number ?? t("numberPlaceholderDraft")}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-on-surface text-sm">
                        {r.name}
                      </td>
                      <td className="px-4 py-3 text-on-surface/60 text-sm">
                        {r.issueDate}
                      </td>
                      <td className="px-4 py-3 text-on-surface/60 text-sm">
                        {r.dueDate || "—"}
                      </td>
                      <td className="px-4 py-3 text-on-surface text-sm text-right font-mono">
                        <MoneyWithBase
                          amount={r.total}
                          currencyCode={r.currencyCode}
                          exchangeRate={r.exchangeRate ?? 1}
                          baseCurrency={baseCurrency}
                        />
                        <OpenAmount row={r} baseCurrency={baseCurrency} />
                      </td>
                      <td className="px-4 py-3">
                        <StateBadge
                          row={r}
                          today={today}
                          word={copyById[r.id]}
                        />
                      </td>
                      {showMyData && (
                        <td className="px-4 py-3 text-center">
                          <CopyIcon word={copyById[r.id]} />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="block md:hidden space-y-3">
            {rows.map((r) => (
              <Link
                key={r.id}
                href={href(r)}
                className="block bg-surface-container rounded-xl p-4 hover:bg-surface-container-high transition-colors"
              >
                <div className="flex items-start justify-between mb-1">
                  <span className="font-mono text-sm text-on-surface">
                    {r.number ?? t("numberPlaceholderDraft")}
                  </span>
                  <MoneyWithBase
                    amount={r.total}
                    currencyCode={r.currencyCode}
                    exchangeRate={r.exchangeRate ?? 1}
                    baseCurrency={baseCurrency}
                    className="font-label text-lg font-bold text-on-surface"
                  />
                </div>
                <p className="text-sm text-on-surface mb-2">{r.name}</p>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-on-surface-variant">
                    {r.issueDate}
                  </span>
                  <span className="flex items-center gap-2">
                    {showMyData && <CopyIcon word={copyById[r.id]} />}
                    <StateBadge row={r} today={today} word={copyById[r.id]} />
                  </span>
                </div>
                <OpenAmount row={r} baseCurrency={baseCurrency} />
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
