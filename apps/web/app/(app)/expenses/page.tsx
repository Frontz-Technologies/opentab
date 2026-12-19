import { can } from "@/lib/permissions";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { FolderTree, Plus, Upload } from "lucide-react";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { db } from "@/lib/db";
import { expenses, expenseCategories } from "@opentab/db/schema";
import { and, eq, desc, count } from "drizzle-orm";
import {
  countExpenseIssues,
  expenseIssueCondition,
  listExpenseIssueKinds,
  type ExpenseIssueKind,
} from "@/lib/documents";
import { ExpenseList } from "./expense-list";
import type { CategoryOption } from "../documents/category-picker";
import { NEEDS_FILTERS, NeedsBar } from "./needs-bar";
import { activeCategories } from "./active-categories";
import { Pagination } from "@/components/ui/pagination";
import {
  parsePage,
  clampPage,
  paginationOffset,
  DEFAULT_PAGE_SIZE,
} from "@/lib/pagination";

const firstParam = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("expenses");
  const params = await searchParams;
  const orgId = session.org.id;

  const needs =
    NEEDS_FILTERS.find((f) => f === firstParam(params.needs)) ?? null;
  const scope = needs
    ? and(eq(expenses.orgId, orgId), expenseIssueCondition(orgId, needs))
    : eq(expenses.orgId, orgId);

  const [[{ total }], counts] = await Promise.all([
    db.select({ total: count() }).from(expenses).where(scope),
    countExpenseIssues(orgId),
  ]);
  // A fix can empty the last page: show the last page that still has rows.
  const page = clampPage(parsePage(params), total);

  const allExpenses = await db
    .select({
      expense: expenses,
      categoryName: expenseCategories.name,
    })
    .from(expenses)
    .leftJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
    .where(scope)
    .orderBy(desc(expenses.createdAt))
    .limit(DEFAULT_PAGE_SIZE)
    .offset(paginationOffset(page));

  const expenseRows = allExpenses.map(({ expense, categoryName }) => ({
    ...expense,
    categoryName,
  }));

  // Fix buttons only on a filtered list, and never for an accountant.
  let fix:
    | {
        kinds: Record<string, ExpenseIssueKind[]>;
        categories: CategoryOption[];
      }
    | undefined;
  if (needs && can(session.role, "books.write")) {
    const issueKinds = await listExpenseIssueKinds(
      orgId,
      expenseRows.map((e) => e.id),
    );
    const shown: ExpenseIssueKind[] =
      needs === "any" ? ["receipt", "category", "vat"] : [needs];
    const kinds: Record<string, ExpenseIssueKind[]> = {};
    for (const { id } of expenseRows) {
      kinds[id] = shown.filter((k) => issueKinds[id]?.includes(k));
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
        <NeedsBar
          active={needs}
          counts={counts}
          carry={{ from: firstParam(params.from), to: firstParam(params.to) }}
        />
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
