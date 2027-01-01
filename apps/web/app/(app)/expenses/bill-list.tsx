"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus, SearchX, Wallet } from "lucide-react";
import { AnimatedFilterBar } from "@/components/ui/animated-filter-bar";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import { BILL_CHIPS } from "@/lib/expenses/bill-chips";
import type { CapabilityOutput } from "@/lib/capabilities";
import type { ExpenseIssueKind } from "@/lib/inbox";
import type { CategoryOption } from "../documents/category-picker";
import { billHref, type BillListParams } from "./bill-params";
import { BILL_STATE_COLORS, billState } from "./bill-state";
import { ExpenseFixes } from "./expense-fixes";

export type BillRow = CapabilityOutput<"search_bills">["items"][number];

interface Props {
  rows: BillRow[];
  params: BillListParams;
  baseCurrency: string;
  canWrite: boolean;
  /** Fix buttons on a list filtered by need; absent for a role that may only read. */
  categories?: CategoryOption[];
}

const CHIP_KEYS = {
  all: "filter.all",
  unpaid: "filter.unpaid",
  paid: "filter.paid",
  void: "filter.void",
} as const;

const TH = "px-4 py-3 font-label text-sm text-on-surface/60";

/** A supplier credit counts against the costs, so its total carries a minus. */
function Total({
  row,
  baseCurrency,
  className,
}: {
  row: BillRow;
  baseCurrency: string;
  className?: string;
}) {
  return (
    <MoneyWithBase
      amount={row.totals.payableTotal}
      currencyCode={row.currencyCode}
      exchangeRate={row.exchangeRate}
      baseCurrency={baseCurrency}
      negate={row.kind === "supplier_credit"}
      className={className}
    />
  );
}

/** The state, and under it what is still open when that is not the whole total. */
function State({ row, baseCurrency }: { row: BillRow; baseCurrency: string }) {
  const t = useTranslations("expenses");
  const state = billState(row);
  const partly =
    row.openBalance !== null &&
    Number(row.openBalance) > 0 &&
    Number(row.openBalance) !== Number(row.totals.payableTotal);
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge className={BILL_STATE_COLORS[state]} variant="outline">
        {t(`state.${state}`)}
      </Badge>
      {row.paidByFile && (
        <span data-testid="paid-by-file" className="text-xs text-on-surface/60">
          {t("proof.mark")}
        </span>
      )}
      {partly && (
        <span
          data-testid="open-balance"
          className="flex items-center gap-1 text-xs text-on-surface-variant"
        >
          {t("openAmount")}
          <MoneyWithBase
            amount={row.openBalance!}
            currencyCode={row.currencyCode}
            exchangeRate={row.exchangeRate}
            baseCurrency={baseCurrency}
          />
        </span>
      )}
    </span>
  );
}

function Empty({
  params,
  canWrite,
}: {
  params: BillListParams;
  canWrite: boolean;
}) {
  const t = useTranslations("expenses");
  const filtered = params.chip !== "all" || !!params.q;
  if (params.needs || filtered) {
    return (
      <div className="text-center py-12 text-on-surface-variant">
        <SearchX className="h-9 w-9 mx-auto mb-2" />
        <p className="text-sm">
          {params.needs && !filtered ? t("needs.empty") : t("noResultsMatch")}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center text-center py-16 px-6">
      <Wallet className="h-12 w-12 text-on-surface-variant mb-4" />
      <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
        {t("noExpenses")}
      </h3>
      <p className="text-sm text-on-surface-variant max-w-sm mb-6">
        {t("noExpensesDescription")}
      </p>
      {canWrite && (
        <Link
          href="/expenses/new"
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
        >
          <Plus className="h-[18px] w-[18px]" />
          {t("addExpense")}
        </Link>
      )}
    </div>
  );
}

/** Search and the state chips; both keep the other filters. */
function Filters({ params }: { params: BillListParams }) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const [search, setSearch] = useState(params.q);
  const go = (over: Partial<BillListParams>) =>
    router.push(billHref({ ...params, q: search.trim(), ...over }));
  return (
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between md:gap-3">
      <form
        className="w-full md:flex-1 md:max-w-md"
        onSubmit={(e) => {
          e.preventDefault();
          go({});
        }}
      >
        <Input
          placeholder={t("searchPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </form>
      <AnimatedFilterBar
        items={BILL_CHIPS.map((c) => ({ value: c, label: t(CHIP_KEYS[c]) }))}
        value={params.chip}
        onValueChange={(chip) => go({ chip: chip as BillListParams["chip"] })}
      />
    </div>
  );
}

/** Who and when: the supplier with their own number under the name. */
function useRowTexts() {
  const t = useTranslations("expenses");
  return (row: BillRow) => ({
    supplier: row.contactName ?? row.counterpartyName ?? t("noSupplier"),
    href: `/expenses/${row.id}`,
  });
}

function Table({
  rows,
  baseCurrency,
  fix,
}: {
  rows: BillRow[];
  baseCurrency: string;
  fix?: (row: BillRow) => ReactNode;
}) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const texts = useRowTexts();
  return (
    <div className="hidden md:block">
      <div className="bg-surface-container rounded-xl overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-on-surface/10">
              <th className={`text-left ${TH}`}>{t("expenseDate")}</th>
              <th className={`text-left ${TH}`}>{t("supplier")}</th>
              <th className={`text-left ${TH}`}>{t("category")}</th>
              <th className={`text-right ${TH}`}>{t("total")}</th>
              <th className={`text-left ${TH}`} />
              {fix && <th className={`text-left ${TH}`}>{t("needs.fix")}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const { supplier, href } = texts(row);
              return (
                <tr
                  key={row.id}
                  data-testid="expense-row"
                  className="border-b border-on-surface/5 hover:bg-surface-container-low transition-colors cursor-pointer"
                  onClick={() => router.push(href)}
                >
                  <td className="px-4 py-3 text-on-surface text-sm">
                    {row.issueDate}
                  </td>
                  <td className="px-4 py-3 text-sm">
                    <Link
                      href={href}
                      className="text-on-surface hover:text-primary transition-colors"
                    >
                      {supplier}
                    </Link>
                    {row.number && (
                      <p className="font-mono text-xs text-on-surface-variant">
                        {row.number}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-on-surface/60 text-sm">
                    {row.categoryName ?? "—"}
                  </td>
                  <td className="px-4 py-3 text-on-surface text-sm text-right font-mono">
                    <Total row={row} baseCurrency={baseCurrency} />
                  </td>
                  <td className="px-4 py-3">
                    <State row={row} baseCurrency={baseCurrency} />
                  </td>
                  {fix && (
                    <td
                      className="px-4 py-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {fix(row)}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The phone layout. */
function Cards({
  rows,
  baseCurrency,
  fix,
}: {
  rows: BillRow[];
  baseCurrency: string;
  fix?: (row: BillRow) => ReactNode;
}) {
  const texts = useRowTexts();
  return (
    <div className="block md:hidden space-y-3">
      {rows.map((row) => {
        const { supplier, href } = texts(row);
        return (
          <div
            key={row.id}
            data-testid="expense-row"
            className="bg-surface-container rounded-xl"
          >
            <Link
              href={href}
              className="block rounded-xl p-4 hover:bg-surface-container-high transition-colors"
            >
              <div className="flex items-start justify-between mb-1">
                <span className="text-xs text-on-surface-variant">
                  {row.issueDate}
                </span>
                <Total
                  row={row}
                  baseCurrency={baseCurrency}
                  className="font-label text-lg font-bold text-on-surface"
                />
              </div>
              <p className="text-sm text-on-surface mb-1">{supplier}</p>
              <div className="flex items-end justify-between gap-2">
                <span className="text-xs text-on-surface-variant">
                  {row.categoryName ?? "—"}
                </span>
                <State row={row} baseCurrency={baseCurrency} />
              </div>
            </Link>
            {fix && <div className="px-4 pb-4">{fix(row)}</div>}
          </div>
        );
      })}
    </div>
  );
}

export function BillList({
  rows,
  params,
  baseCurrency,
  canWrite,
  categories,
}: Props) {
  const wanted: ExpenseIssueKind[] =
    params.needs === undefined || params.needs === "any"
      ? ["receipt", "category", "vat"]
      : [params.needs];
  const fix =
    params.needs && categories
      ? (row: BillRow) => (
          <ExpenseFixes
            expenseId={row.id}
            documentKind={row.kind as "bill" | "supplier_credit"}
            kinds={wanted.filter((k) => row.needs.includes(k))}
            categories={categories}
          />
        )
      : undefined;

  return (
    <div className="space-y-4">
      <Filters params={params} />
      {rows.length === 0 ? (
        <Empty params={params} canWrite={canWrite} />
      ) : (
        <>
          <Table rows={rows} baseCurrency={baseCurrency} fix={fix} />
          <Cards rows={rows} baseCurrency={baseCurrency} fix={fix} />
        </>
      )}
    </div>
  );
}
