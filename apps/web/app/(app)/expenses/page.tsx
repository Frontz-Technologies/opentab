import { redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FolderTree, Plus, Upload } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Pagination } from "@/components/ui/pagination";
import { runAction } from "@/lib/web-context";
import { inOrg } from "@/lib/tenancy";
import { ensureCategoriesSeeded } from "@/lib/expenses";
import { can } from "@/lib/permissions";
import { clampPage, DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { getSession } from "@/lib/session";
import { BillList } from "./bill-list";
import { billParams, billSearchInput } from "./bill-params";
import { NeedsBar } from "./needs-bar";

const LINK =
  "inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg font-medium text-sm transition-colors";

export default async function ExpensesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("expenses");
  const params = billParams(await searchParams);
  const canWrite = can(session.role, "books.write");
  // A fix row picks a category. A new organisation has none until it is needed.
  const withCategories = !!params.needs && canWrite;
  if (withCategories) {
    const { id: orgId, countryCode } = session.org;
    await inOrg({ orgId, userId: session.user.id }, (db) =>
      ensureCategoriesSeeded(orgId, countryCode, db),
    );
  }
  const load = async (page: number) => {
    const result = await runAction("search_bills", {
      ...billSearchInput({ ...params, page }),
      withCategories,
    });
    if (!result.ok) throw new Error(`search_bills: ${result.error.code}`);
    return result.data;
  };

  let list = await load(params.page);
  // A fix can empty the last page: show the last page that still has rows.
  const page = clampPage(params.page, list.total);
  if (page !== params.page) list = await load(page);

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
              className={`${LINK} border border-on-surface/10 text-on-surface/60 hover:bg-surface-container-low`}
            >
              <FolderTree className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("categories")}</span>
            </Link>
            {canWrite && (
              <>
                <Link
                  href="/import/expenses"
                  aria-label={t("import")}
                  className={`${LINK} border border-on-surface/20 text-on-surface hover:bg-surface-container-low`}
                >
                  <Upload className="h-[18px] w-[18px]" />
                  <span className="hidden sm:inline">{t("import")}</span>
                </Link>
                <Link
                  href="/expenses/new"
                  aria-label={t("addExpense")}
                  className={`${LINK} bg-primary text-on-primary hover:bg-primary/80`}
                >
                  <Plus className="h-[18px] w-[18px]" />
                  <span className="hidden sm:inline">{t("addExpense")}</span>
                </Link>
              </>
            )}
          </div>
        }
      />
      <div className="px-6 py-6">
        <NeedsBar params={params} counts={list.needsCounts!} />
        <BillList
          key={`${params.chip}:${params.q}:${params.needs}`}
          rows={list.items}
          params={{ ...params, page }}
          baseCurrency={session.org.defaultCurrency}
          canWrite={canWrite}
          categories={list.categories}
        />
        <Pagination
          totalItems={list.total}
          pageSize={DEFAULT_PAGE_SIZE}
          currentPage={page}
          className="mt-6"
        />
      </div>
    </>
  );
}
