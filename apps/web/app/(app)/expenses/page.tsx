import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { FolderTree, Plus, Upload } from "lucide-react";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { db } from "@/lib/db";
import { expenses, expenseCategories } from "@opentab/db/schema";
import { and, eq, desc, count, inArray, sql } from "drizzle-orm";
import { listExpenseIssues } from "@/lib/documents";
import { ExpenseList } from "./expense-list";
import type { ExpenseFixKind } from "./expense-fixes";
import type { CategoryOption } from "./category-picker";
import { NEEDS_FILTERS, NeedsBar, type NeedsFilter } from "./needs-bar";
import { activeCategories } from "./active-categories";
import { Pagination } from "@/components/ui/pagination";
import {
  parsePage,
  paginationOffset,
  DEFAULT_PAGE_SIZE,
} from "@/lib/pagination";

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("expenses");
  const params = await searchParams;
  const page = parsePage(params);
  const orgId = session.org.id;

  const issues = await listExpenseIssues(orgId);
  const idsByFilter: Record<NeedsFilter, string[]> = {
    ...issues,
    any: [...new Set([...issues.receipt, ...issues.category, ...issues.vat])],
  };
  const counts = Object.fromEntries(
    NEEDS_FILTERS.map((f) => [f, idsByFilter[f].length]),
  ) as Record<NeedsFilter, number>;
  const rawNeeds = Array.isArray(params.needs) ? params.needs[0] : params.needs;
  const needs = NEEDS_FILTERS.find((f) => f === rawNeeds) ?? null;
  const scope = needs
    ? and(
        eq(expenses.orgId, orgId),
        idsByFilter[needs].length > 0
          ? inArray(expenses.id, idsByFilter[needs])
          : sql`false`,
      )
    : eq(expenses.orgId, orgId);

  const [allExpenses, [{ total }]] = await Promise.all([
    db
      .select({
        expense: expenses,
        categoryName: expenseCategories.name,
      })
      .from(expenses)
      .leftJoin(
        expenseCategories,
        eq(expenseCategories.id, expenses.categoryId),
      )
      .where(scope)
      .orderBy(desc(expenses.createdAt))
      .limit(DEFAULT_PAGE_SIZE)
      .offset(paginationOffset(page)),
    db.select({ total: count() }).from(expenses).where(scope),
  ]);

  const expenseRows = allExpenses.map(({ expense, categoryName }) => ({
    ...expense,
    categoryName,
  }));

  // Fix buttons only on a filtered list, and never for an accountant.
  let fix:
    | { kinds: Record<string, ExpenseFixKind[]>; categories: CategoryOption[] }
    | undefined;
  if (needs && session.role !== "accountant") {
    const shown: ExpenseFixKind[] =
      needs === "any" ? ["receipt", "category", "vat"] : [needs];
    const kinds: Record<string, ExpenseFixKind[]> = {};
    for (const { id } of expenseRows) {
      kinds[id] = shown.filter((k) => issues[k].includes(id));
    }
    fix = {
      kinds,
      categories: await activeCategories(orgId, session.org.countryCode),
    };
  }

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
        actions={
          <div className="flex gap-2">
            <Link
              href="/expenses/categories"
              aria-label={t("categories")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg border border-on-surface/10 text-on-surface/60 font-medium text-sm hover:bg-surface-container-low transition-colors"
            >
              <FolderTree className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("categories")}</span>
            </Link>
            <Link
              href="/import/expenses"
              aria-label={t("import")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg border border-on-surface/20 text-on-surface font-medium text-sm hover:bg-surface-container-low transition-colors"
            >
              <Upload className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("import")}</span>
            </Link>
            <Link
              href="/expenses/new"
              aria-label={t("addExpense")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg bg-primary text-on-primary font-medium text-sm hover:bg-primary/80 transition-colors"
            >
              <Plus className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("addExpense")}</span>
            </Link>
          </div>
        }
      />
      <div className="px-6 py-6">
        <NeedsBar active={needs} counts={counts} />
        {needs && total === 0 ? (
          <p className="py-12 text-center text-sm text-on-surface-variant">
            {t("needs.empty")}
          </p>
        ) : (
          <ExpenseList
            expenses={expenseRows}
            baseCurrency={session.org.defaultCurrency}
            fix={fix}
          />
        )}
        <Pagination
          totalItems={total}
          pageSize={DEFAULT_PAGE_SIZE}
          currentPage={page}
          className="mt-6"
        />
      </div>
    </>
  );
}
