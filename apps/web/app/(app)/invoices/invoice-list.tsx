"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  AlertCircle,
  CheckCircle2,
  Plus,
  ReceiptText,
  RefreshCw,
  SearchX,
  XCircle,
} from "lucide-react";
import type { Invoice } from "@opentab/db/schema";
import {
  INVOICE_STATUS,
  isInvoiceOverdue,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";
import { MoneyWithBase } from "@/components/ui/money-with-base";

interface InvoiceListProps {
  invoices: Invoice[];
  /** The user's calendar date (YYYY-MM-DD): the day "overdue" is measured on. */
  today: string;
  /** The server already limited the rows to overdue invoices (`?filter=overdue`). */
  overdueOnly?: boolean;
  /** The chip to start on when the page opens without the overdue filter. */
  initialFilter?: "draft" | "sent" | "paid";
  /** The search text kept in the URL (`?q=`) when a chip reloads the page. */
  initialSearch?: string;
  baseCurrency: string;
  showMyData?: boolean;
  mydataStatusByInvoice?: Record<string, number | null>;
}

const statusColors: Record<number, string> = {
  [INVOICE_STATUS.DRAFT]:
    "bg-surface-container-highest text-on-surface-variant",
  [INVOICE_STATUS.PUBLISHED]:
    "bg-secondary-container text-on-secondary-container",
  [INVOICE_STATUS.SENT]: "bg-secondary-container text-on-secondary-container",
  [INVOICE_STATUS.PARTIAL]: "bg-warning/15 text-warning",
  [INVOICE_STATUS.PAID]: "bg-primary-container/20 text-primary",
  [INVOICE_STATUS.CANCELLED]: "bg-tertiary-container/20 text-tertiary",
};

function getStatusLabel(
  invoice: Invoice,
  today: string,
  t: ReturnType<typeof useTranslations>,
): string {
  if (isInvoiceOverdue(invoice, today)) return t("statusOverdue");
  const labels: Record<number, string> = {
    [INVOICE_STATUS.DRAFT]: t("statusDraft"),
    [INVOICE_STATUS.PUBLISHED]: t("statusPublished"),
    [INVOICE_STATUS.SENT]: t("statusSent"),
    [INVOICE_STATUS.PARTIAL]: t("statusPartial"),
    [INVOICE_STATUS.PAID]: t("statusPaid"),
    [INVOICE_STATUS.CANCELLED]: t("statusCancelled"),
  };
  return labels[invoice.status] ?? "";
}

function getStatusColor(invoice: Invoice, today: string): string {
  if (isInvoiceOverdue(invoice, today))
    return "bg-tertiary-container/20 text-tertiary-container";
  return statusColors[invoice.status] ?? "";
}

type StatusFilter = "all" | "draft" | "sent" | "paid" | "overdue";

function matchesStatus(
  inv: Invoice,
  filter: StatusFilter,
  today: string,
): boolean {
  if (filter === "draft") return inv.status === INVOICE_STATUS.DRAFT;
  if (filter === "sent")
    return inv.status === INVOICE_STATUS.SENT && !isInvoiceOverdue(inv, today);
  if (filter === "paid") return inv.status === INVOICE_STATUS.PAID;
  if (filter === "overdue") return isInvoiceOverdue(inv, today);
  return true;
}

function matchesSearch(inv: Invoice, search: string): boolean {
  const needle = search.toLowerCase();
  return (
    !search ||
    (inv.invoiceNumber?.toLowerCase().includes(needle) ?? false) ||
    inv.contactName.toLowerCase().includes(needle)
  );
}

/** The page a chip opens when the overdue filter (a server filter) changes. */
function filterHref(key: StatusFilter, search: string): string {
  let href = "/invoices";
  if (key === "overdue") href = "/invoices?filter=overdue";
  else if (key !== "all") href = `/invoices?status=${key}`;
  if (!search) return href;
  return `${href}${href.includes("?") ? "&" : "?"}q=${encodeURIComponent(search)}`;
}

function MyDataStatusIcon({ status }: { status: number | null }) {
  if (status === null) return null;
  if (status === COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED) {
    return (
      <CheckCircle2
        className="inline-block h-4 w-4 text-primary"
        aria-label="myDATA confirmed"
      />
    );
  }
  if (
    status === COUNTRY_INTEGRATION_SUBMISSION_STATUS.PENDING ||
    status === COUNTRY_INTEGRATION_SUBMISSION_STATUS.SUBMITTED ||
    status === COUNTRY_INTEGRATION_SUBMISSION_STATUS.RETRY_SCHEDULED
  ) {
    return (
      <RefreshCw
        className="inline-block h-4 w-4 text-on-surface-variant animate-spin"
        aria-label="myDATA pending"
      />
    );
  }
  if (status === COUNTRY_INTEGRATION_SUBMISSION_STATUS.CANCELLED) {
    return (
      <XCircle
        className="inline-block h-4 w-4 text-on-surface-variant"
        aria-label="myDATA cancelled"
      />
    );
  }
  return (
    <AlertCircle
      className="inline-block h-4 w-4 text-tertiary"
      aria-label="myDATA failed"
    />
  );
}

export function InvoiceList({
  invoices,
  today,
  overdueOnly = false,
  initialFilter,
  initialSearch,
  baseCurrency,
  showMyData,
  mydataStatusByInvoice,
}: InvoiceListProps) {
  const t = useTranslations("invoices");
  const router = useRouter();
  const [search, setSearch] = useState(initialSearch ?? "");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(
    overdueOnly ? "overdue" : (initialFilter ?? "all"),
  );

  const filtered = invoices.filter(
    (inv) =>
      matchesSearch(inv, search) && matchesStatus(inv, statusFilter, today),
  );

  // "Overdue" is a server filter, so its count and pages cover every invoice,
  // not only the page on screen; the other chips filter the loaded page.
  const changeFilter = (key: StatusFilter) => {
    if ((key === "overdue") !== overdueOnly)
      router.push(filterHref(key, search));
    else setStatusFilter(key);
  };
  const filters: { key: StatusFilter; label: string }[] = [
    { key: "all", label: t("filterAll") },
    { key: "draft", label: t("filterDraft") },
    { key: "sent", label: t("filterSent") },
    { key: "paid", label: t("filterPaid") },
    { key: "overdue", label: t("filterOverdue") },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-3">
        <Input
          placeholder={t("searchPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full md:flex-1 md:max-w-md"
        />
        <AnimatedFilterBar
          items={filters.map((f) => ({ value: f.key, label: f.label }))}
          value={statusFilter}
          onValueChange={changeFilter}
        />
      </div>

      {filtered.length === 0 ? (
        invoices.length === 0 && !overdueOnly ? (
          <div className="flex flex-col items-center text-center py-16 px-6">
            <ReceiptText className="h-12 w-12 text-on-surface-variant mb-4" />
            <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
              {t("noInvoices")}
            </h3>
            <p className="text-sm text-on-surface-variant max-w-sm mb-6">
              {t("noInvoicesDescription")}
            </p>
            <Link
              href="/invoices/new"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
            >
              <Plus className="h-[18px] w-[18px]" />
              {t("addInvoice")}
            </Link>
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
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("number")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("client")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("issueDate")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("dueDate")}
                    </th>
                    <th className="text-right px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("total")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("status")}
                    </th>
                    {showMyData && (
                      <th className="text-center px-4 py-3 font-label text-sm text-on-surface/60">
                        myDATA
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((invoice) => (
                    <tr
                      key={invoice.id}
                      className="border-b border-on-surface/5 hover:bg-surface-container-low transition-colors cursor-pointer"
                      onClick={() => router.push(`/invoices/${invoice.id}`)}
                    >
                      <td className="px-4 py-3">
                        <Link
                          href={`/invoices/${invoice.id}`}
                          className="text-on-surface hover:text-primary transition-colors font-medium font-mono text-sm"
                        >
                          {invoice.invoiceNumber ?? t("numberPlaceholderDraft")}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-on-surface text-sm">
                        {invoice.contactName}
                      </td>
                      <td className="px-4 py-3 text-on-surface/60 text-sm">
                        {invoice.issueDate}
                      </td>
                      <td className="px-4 py-3 text-on-surface/60 text-sm">
                        {invoice.dueDate || "\u2014"}
                      </td>
                      <td className="px-4 py-3 text-on-surface text-sm text-right font-mono">
                        <MoneyWithBase
                          amount={invoice.total}
                          currencyCode={invoice.currencyCode}
                          exchangeRate={invoice.exchangeRate}
                          baseCurrency={baseCurrency}
                        />
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          className={getStatusColor(invoice, today)}
                          variant="outline"
                        >
                          {getStatusLabel(invoice, today, t)}
                        </Badge>
                      </td>
                      {showMyData && (
                        <td className="px-4 py-3 text-center">
                          <MyDataStatusIcon
                            status={mydataStatusByInvoice?.[invoice.id] ?? null}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="block md:hidden space-y-3">
            {filtered.map((invoice) => (
              <Link
                key={invoice.id}
                href={`/invoices/${invoice.id}`}
                className="block bg-surface-container rounded-xl p-4 hover:bg-surface-container-high transition-colors"
              >
                <div className="flex items-start justify-between mb-1">
                  <span className="font-mono text-sm text-on-surface">
                    {invoice.invoiceNumber ?? t("numberPlaceholderDraft")}
                  </span>
                  <MoneyWithBase
                    amount={invoice.total}
                    currencyCode={invoice.currencyCode}
                    exchangeRate={invoice.exchangeRate}
                    baseCurrency={baseCurrency}
                    className="font-label text-lg font-bold text-on-surface"
                  />
                </div>
                <p className="text-sm text-on-surface mb-2">
                  {invoice.contactName}
                </p>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-on-surface-variant">
                    {invoice.issueDate}
                  </span>
                  <Badge
                    className={getStatusColor(invoice, today)}
                    variant="outline"
                  >
                    {getStatusLabel(invoice, today, t)}
                  </Badge>
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
