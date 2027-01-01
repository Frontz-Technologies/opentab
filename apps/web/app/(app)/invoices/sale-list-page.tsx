import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Plus, Upload } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Pagination } from "@/components/ui/pagination";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { enabledIntegrations } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { toSaleRow } from "@/lib/invoicing";
import { can } from "@/lib/permissions";
import { DEFAULT_PAGE_SIZE, clampPage, parsePage } from "@/lib/pagination";
import type { SessionContext } from "@/lib/session";
import { inOrg } from "@/lib/tenancy";
import { SaleList } from "./sale-list";
import { loadSaleList } from "./sale-load";
import { saleChip } from "./sale-params";
import { SALE_SCREENS, type SaleKind } from "./sale-screen";

type Params = Record<string, string | string[] | undefined>;

/** The label key of the "new" button of each kind. */
const ADD_KEYS: Record<SaleKind, string> = {
  invoice: "addInvoice",
  credit_note: "addCreditNote",
  quote: "addQuote",
};

/** The invoice, credit note or quote list, read from `document`. */
export async function SaleListPage({
  session,
  params,
  kind = "invoice",
}: {
  session: SessionContext;
  params: Params;
  kind?: SaleKind;
}) {
  const t = await getTranslations(SALE_SCREENS[kind].texts);
  const ctx = await contextForWeb();
  const today = todayFor(ctx);
  let page = await loadSaleList(params, today, kind);
  // A page past the end shows the last page.
  const current = clampPage(parsePage(params), page.total);
  if (current !== parsePage(params)) {
    page = await loadSaleList(
      { ...params, page: String(current) },
      today,
      kind,
    );
  }
  const q = typeof params.q === "string" ? params.q.slice(0, 100) : "";
  const canWrite = can(session.role, "books.write");
  const screen = SALE_SCREENS[kind];
  const addKey = ADD_KEYS[kind];
  // A quote never comes from the tax authority, so no import link and no myDATA column.
  const showMyData =
    kind !== "quote" &&
    isDirectSubmissionEnabled() &&
    (
      await inOrg(
        { orgId: session.org.id, userId: session.user.id },
        (db) => enabledIntegrations(db, session.org),
        { readOnly: true },
      )
    ).some((i) => i.kind === "mydata");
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
              {kind !== "quote" && (
                <Link
                  href={`/import${screen.path}`}
                  aria-label={t("import")}
                  className={`${link} border border-on-surface/20 text-on-surface hover:bg-surface-container-low`}
                >
                  <Upload className="h-[18px] w-[18px]" />
                  <span className="hidden sm:inline">{t("import")}</span>
                </Link>
              )}
              <Link
                href={`${screen.path}/new`}
                aria-label={t(addKey)}
                className={`${link} bg-primary text-on-primary hover:bg-primary/80`}
              >
                <Plus className="h-[18px] w-[18px]" />
                <span className="hidden sm:inline">{t(addKey)}</span>
              </Link>
            </div>
          ) : undefined
        }
      />
      <div className="px-6 py-6">
        <SaleList
          key={`${saleChip(params, kind)}:${q}`}
          rows={page.items.map(toSaleRow)}
          today={today}
          baseCurrency={session.org.defaultCurrency}
          kind={kind}
          chip={saleChip(params, kind)}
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
