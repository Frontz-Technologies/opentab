import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus, Upload } from "lucide-react";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { db } from "@/lib/db";
import {
  invoices,
  countryIntegrationSubmissions,
  COUNTRY_INTEGRATION_SUBMISSION_STATUS,
} from "@opentab/db/schema";
import {
  eq,
  desc,
  count,
  and,
  inArray,
  sql,
  getTableColumns,
} from "drizzle-orm";
import { openBalance } from "@/lib/reports";
import { enabledIntegrations, getCountryProvider } from "@/lib/country";
import { isDirectSubmissionEnabled } from "@/lib/config";
import { contextForWeb, todayFor } from "@/lib/capabilities";
import { InvoiceList } from "./invoice-list";
import { overdueWhere } from "./overdue-where";
import { DOCUMENT_READ_KINDS } from "@/lib/documents";
import { SaleListPage } from "./sale-list-page";
import { Pagination } from "@/components/ui/pagination";
import {
  parsePage,
  paginationOffset,
  DEFAULT_PAGE_SIZE,
} from "@/lib/pagination";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  // Once the switch is on, the list reads the document tables instead.
  if (DOCUMENT_READ_KINDS.includes("invoice")) {
    return <SaleListPage session={session} params={await searchParams} />;
  }

  const t = await getTranslations("invoices");
  const params = await searchParams;
  const page = parsePage(params);
  const ctx = await contextForWeb();
  const today = todayFor(ctx);
  const overdueOnly = params.filter === "overdue";
  const initialFilter = (["draft", "sent", "paid"] as const).find(
    (f) => f === params.status,
  );
  const where = overdueOnly
    ? overdueWhere(session.org.id, today)
    : eq(invoices.orgId, session.org.id);

  const [allInvoices, [{ total }]] = await Promise.all([
    db
      // `balance` is the open balance (not the stored column), so the overdue chip ignores credited invoices.
      .select({
        ...getTableColumns(invoices),
        balance: sql<string>`${openBalance("invoice")}::numeric(12,2)::text`,
      })
      .from(invoices)
      .where(where)
      .orderBy(desc(invoices.createdAt), desc(invoices.id))
      .limit(DEFAULT_PAGE_SIZE)
      .offset(paginationOffset(page)),
    db.select({ total: count() }).from(invoices).where(where),
  ]);

  const provider = getCountryProvider(session.org.countryCode);
  // With direct submission switched off there is no submission UI or status.
  const mydataConnected =
    isDirectSubmissionEnabled() &&
    (await enabledIntegrations(db, session.org)).some(
      (i) => i.kind === "mydata",
    );
  const mydataStatusByInvoice: Record<string, number | null> = {};
  if (mydataConnected && allInvoices.length > 0) {
    const submissions = await db
      .select({
        invoiceId: countryIntegrationSubmissions.invoiceId,
        status: countryIntegrationSubmissions.status,
        createdAt: countryIntegrationSubmissions.createdAt,
      })
      .from(countryIntegrationSubmissions)
      .where(
        and(
          eq(countryIntegrationSubmissions.orgId, session.org.id),
          eq(countryIntegrationSubmissions.countryCode, provider.code),
          eq(countryIntegrationSubmissions.kind, "mydata"),
          inArray(
            countryIntegrationSubmissions.invoiceId,
            allInvoices.map((i) => i.id),
          ),
        ),
      )
      // A confirmed row wins over a newer failed one.
      .orderBy(
        sql`${countryIntegrationSubmissions.status} = ${COUNTRY_INTEGRATION_SUBMISSION_STATUS.CONFIRMED} desc`,
        desc(countryIntegrationSubmissions.createdAt),
      );

    for (const s of submissions) {
      if (s.invoiceId && mydataStatusByInvoice[s.invoiceId] === undefined) {
        mydataStatusByInvoice[s.invoiceId] = s.status;
      }
    }
  }

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
        actions={
          <div className="flex items-center gap-2">
            <Link
              href="/import/invoices"
              aria-label={t("import")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg border border-on-surface/20 text-on-surface font-medium text-sm hover:bg-surface-container-low transition-colors"
            >
              <Upload className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("import")}</span>
            </Link>
            <Link
              href="/invoices/new"
              aria-label={t("addInvoice")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg bg-primary text-on-primary font-medium text-sm hover:bg-primary/80 transition-colors"
            >
              <Plus className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("addInvoice")}</span>
            </Link>
          </div>
        }
      />
      <div className="px-6 py-6">
        <InvoiceList
          key={overdueOnly ? "overdue" : (initialFilter ?? "all")}
          invoices={allInvoices}
          today={today}
          overdueOnly={overdueOnly}
          initialFilter={initialFilter}
          initialSearch={
            typeof params.q === "string" ? params.q.slice(0, 200) : undefined
          }
          baseCurrency={session.org.defaultCurrency}
          showMyData={mydataConnected}
          mydataStatusByInvoice={mydataStatusByInvoice}
        />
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
