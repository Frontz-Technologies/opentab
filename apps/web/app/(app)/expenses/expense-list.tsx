"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus, SearchX, Wallet } from "lucide-react";
import type { Expense } from "@opentab/db/schema";
import { Input } from "@/components/ui/input";
import { MoneyWithBase } from "@/components/ui/money-with-base";
import type { CategoryOption } from "../documents/category-picker";
import type { ExpenseIssueKind } from "@/lib/documents";
import { ExpenseFixes } from "./expense-fixes";

interface ExpenseRow extends Expense {
  categoryName: string | null;
}

interface ExpenseListProps {
  expenses: ExpenseRow[];
  baseCurrency: string;
  /** Fix buttons per expense id, shown on the "Needs attention" list. */
  fix?: {
    kinds: Record<string, ExpenseIssueKind[]>;
    categories: CategoryOption[];
  };
}

export function ExpenseList({ expenses, baseCurrency, fix }: ExpenseListProps) {
  const t = useTranslations("expenses");
  const router = useRouter();
  const [search, setSearch] = useState("");

  const filtered = expenses.filter((exp) => {
    return (
      !search ||
      exp.expenseNumber.toLowerCase().includes(search.toLowerCase()) ||
      (exp.contactName ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (exp.description ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (exp.supplierInvoiceNumber ?? "")
        .toLowerCase()
        .includes(search.toLowerCase())
    );
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
        <Input
          placeholder={t("searchPlaceholder")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full md:max-w-sm"
        />
      </div>

      {filtered.length === 0 ? (
        expenses.length === 0 ? (
          <div className="flex flex-col items-center text-center py-16 px-6">
            <Wallet className="h-12 w-12 text-on-surface-variant mb-4" />
            <h3 className="font-headline text-xl font-semibold text-on-surface mb-2">
              {t("noExpenses")}
            </h3>
            <p className="text-sm text-on-surface-variant max-w-sm mb-6">
              {t("noExpensesDescription")}
            </p>
            <Link
              href="/expenses/new"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 font-label text-sm font-medium text-on-primary transition-colors hover:bg-primary/90"
            >
              <Plus className="h-[18px] w-[18px]" />
              {t("addExpense")}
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
                      {t("expenseDate")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("supplier")}
                    </th>
                    <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("category")}
                    </th>
                    <th className="text-right px-4 py-3 font-label text-sm text-on-surface/60">
                      {t("total")}
                    </th>
                    {fix ? (
                      <th className="text-left px-4 py-3 font-label text-sm text-on-surface/60">
                        {t("needs.fix")}
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((expense) => {
                    const supplier = expense.contactName ?? "—";
                    return (
                      <tr
                        key={expense.id}
                        data-testid="expense-row"
                        className="border-b border-on-surface/5 hover:bg-surface-container-low transition-colors cursor-pointer"
                        onClick={() => router.push(`/expenses/${expense.id}`)}
                      >
                        <td className="px-4 py-3 text-on-surface text-sm">
                          {expense.expenseDate}
                        </td>
                        <td className="px-4 py-3 text-on-surface text-sm">
                          {supplier}
                        </td>
                        <td className="px-4 py-3 text-on-surface/60 text-sm">
                          {expense.categoryName ?? "—"}
                        </td>
                        <td className="px-4 py-3 text-on-surface text-sm text-right font-mono">
                          <MoneyWithBase
                            amount={expense.total}
                            currencyCode={expense.currencyCode}
                            exchangeRate={expense.exchangeRate}
                            baseCurrency={baseCurrency}
                          />
                        </td>
                        {fix ? (
                          <td
                            className="px-4 py-3"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ExpenseFixes
                              expenseId={expense.id}
                              kinds={fix.kinds[expense.id] ?? []}
                              categories={fix.categories}
                            />
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="block md:hidden space-y-3">
            {filtered.map((expense) => {
              const supplier = expense.contactName ?? "—";
              return (
                <div
                  key={expense.id}
                  data-testid="expense-row"
                  className="bg-surface-container rounded-xl"
                >
                  <Link
                    href={`/expenses/${expense.id}`}
                    className="block rounded-xl p-4 hover:bg-surface-container-high transition-colors"
                  >
                    <div className="flex items-start justify-between mb-1">
                      <span className="text-xs text-on-surface-variant">
                        {expense.expenseDate}
                      </span>
                      <MoneyWithBase
                        amount={expense.total}
                        currencyCode={expense.currencyCode}
                        exchangeRate={expense.exchangeRate}
                        baseCurrency={baseCurrency}
                        className="font-label text-lg font-bold text-on-surface"
                      />
                    </div>
                    <p className="text-sm text-on-surface mb-1">{supplier}</p>
                    <span className="text-xs text-on-surface-variant">
                      {expense.categoryName ?? "—"}
                    </span>
                  </Link>
                  {fix ? (
                    <div className="px-4 pb-4">
                      <ExpenseFixes
                        expenseId={expense.id}
                        kinds={fix.kinds[expense.id] ?? []}
                        categories={fix.categories}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
