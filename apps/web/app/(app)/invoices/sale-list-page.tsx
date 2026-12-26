import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Plus, Upload } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Pagination } from "@/components/ui/pagination";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { enabledIntegrations } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { toSaleRow } from "@/lib/invoicing";
import { can } from "@/lib/permissions";
import { DEFAULT_PAGE_SIZE, clampPage, parsePage } from "@/lib/pagination";
import type { SessionContext } from "@/lib/session";
import { SaleList } from "./sale-list";
import { loadSaleList } from "./sale-load";
import { saleChip } from "./sale-params";

type Params = Record<string, string | string[] | undefined>;

/** The invoice list read from `document`; used once the switch is on. */
export async function SaleListPage({
  session,
  params,
}: {
  session: SessionContext;
  params: Params;
}) {
  const t = await getTranslations("invoices");
  const ctx = await contextForWeb();
  const today = todayFor(ctx);
  let page = await loadSaleList(params, today);
  // A page past the end shows the last page.
  const current = clampPage(parsePage(params), page.total);
  if (current !== parsePage(params)) {
    page = await loadSaleList({ ...params, page: String(current) }, today);
  }
  const q = typeof params.q === "string" ? params.q.slice(0, 100) : "";
  const canWrite = can(session.role, "books.write");
  const showMyData =
    isDirectSubmissionEnabled() &&
    (await enabledIntegrations(ctx.db, session.org)).some(
      (i) => i.kind === "mydata",
    );
  const copyById = Object.fromEntries(
    page.items.map((i) => [i.id, i.copyStatus]),
  );
  const link =
    "inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg font-medium text-sm transition-colors";

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
        actions={
          canWrite ? (
            <div className="flex items-center gap-2">
              <Link
                href="/import/invoices"
                aria-label={t("import")}
                className={`${link} border border-on-surface/20 text-on-surface hover:bg-surface-container-low`}
              >
                <Upload className="h-[18px] w-[18px]" />
                <span className="hidden sm:inline">{t("import")}</span>
              </Link>
              <Link
                href="/invoices/new"
                aria-label={t("addInvoice")}
                className={`${link} bg-primary text-on-primary hover:bg-primary/80`}
              >
                <Plus className="h-[18px] w-[18px]" />
                <span className="hidden sm:inline">{t("addInvoice")}</span>
              </Link>
            </div>
          ) : undefined
        }
      />
      <div className="px-6 py-6">
        <SaleList
          key={`${saleChip(params)}:${q}`}
          rows={page.items.map(toSaleRow)}
          today={today}
          baseCurrency={session.org.defaultCurrency}
          chip={saleChip(params)}
          q={q}
          canWrite={canWrite}
          showMyData={showMyData}
          copyById={copyById}
        />
        <Pagination
          totalItems={page.total}
          pageSize={DEFAULT_PAGE_SIZE}
          currentPage={current}
          className="mt-6"
        />
      </div>
    </>
  );
}
