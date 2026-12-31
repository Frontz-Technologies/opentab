import { can } from "@/lib/permissions";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { SyncStatusNotice } from "@/components/sync-status-notice";
import { Pagination } from "@/components/ui/pagination";
import {
  countDocuments,
  describeGroups,
  groupExceptions,
  listDocuments,
  listExceptions,
} from "@/lib/documents";
import { fillMissingVat } from "@/lib/country";
import { documentFilterSchema } from "@/lib/entities";
import {
  clampPage,
  DEFAULT_PAGE_SIZE,
  paginationOffset,
} from "@/lib/pagination";
import { and, asc, eq } from "drizzle-orm";
import { expenseCategories } from "@opentab/db/schema";
import { db } from "@/lib/db";
import { ensureCategoriesSeeded } from "@/lib/expenses";
import { getMailboxAccountView } from "@/lib/mailbox";
import { getSession } from "@/lib/session";
import { mailboxErrorKey } from "../settings/integrations/mailbox/error-message";
import { getUserNumberFormat } from "./user-number-format";
import { DocumentList } from "./document-list";
import { DocumentsFilters } from "./documents-filters";
import { DocumentsTabs } from "./documents-tabs";
import { TodoList } from "./todo-list";
import { supplierOptions } from "./supplier-options";

/** Active categories of the org, for the "missing category" rows. */
async function activeCategories(orgId: string) {
  return db
    .select({ id: expenseCategories.id, name: expenseCategories.name })
    .from(expenseCategories)
    .where(
      and(
        eq(expenseCategories.orgId, orgId),
        eq(expenseCategories.active, true),
      ),
    )
    .orderBy(asc(expenseCategories.sortOrder));
}

type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function DocumentsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("documents");
  const tMailbox = await getTranslations("settings.mailbox");
  const params = await searchParams;
  const filters = documentFilterSchema.parse({
    tab: first(params.tab),
    direction: first(params.direction),
    from: first(params.from),
    to: first(params.to),
    page: first(params.page),
  });
  const orgId = session.org.id;
  // Only an owner or admin can open the mailbox settings and fix it.
  const mailbox = can(session.role, "settings.manage")
    ? await getMailboxAccountView(orgId)
    : null;
  const numberFormat = await getUserNumberFormat(session.user.id);
  const period = { from: filters.from, to: filters.to };

  const exceptions = await listExceptions(orgId, { period });
  let body;
  if (filters.tab === "todo") {
    const canEdit = can(session.role, "books.write");
    // A new organisation has no categories until one is first needed.
    if (canEdit) {
      await ensureCategoriesSeeded(orgId, session.org.countryCode);
    }
    const groups = await describeGroups(
      orgId,
      groupExceptions(exceptions),
      fillMissingVat,
    );
    const suppliers = canEdit
      ? await supplierOptions(
          orgId,
          session.user.id,
          groups.flatMap((g) => g.rows),
        )
      : [];
    body = (
      <TodoList
        suppliers={suppliers}
        groups={groups}
        canEdit={canEdit}
        numberFormat={numberFormat}
        categories={await activeCategories(orgId)}
      />
    );
  } else {
    const query = { direction: filters.direction, period };
    const total = await countDocuments(orgId, query);
    // A page number past the end shows the last page, not an empty list.
    const page = clampPage(filters.page, total);
    const rows = await listDocuments(orgId, {
      ...query,
      limit: DEFAULT_PAGE_SIZE,
      offset: paginationOffset(page),
    });
    const filtered = Boolean(filters.direction || filters.from || filters.to);
    body = (
      <>
        <DocumentList
          rows={rows}
          filtered={filtered}
          numberFormat={numberFormat}
        />
        <Pagination
          totalItems={total}
          pageSize={DEFAULT_PAGE_SIZE}
          currentPage={page}
          className="mt-6"
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <div className="px-6 py-6">
        {mailbox && (
          <SyncStatusNotice
            label={tMailbox("title")}
            href="/settings/integrations/mailbox"
            row={{
              enabled: mailbox.enabled,
              lastError: mailbox.sync?.lastError ?? null,
              lastSuccessAt: mailbox.sync?.lastSuccessAt ?? null,
              since: mailbox.savedAt,
            }}
            errorText={
              mailbox.sync?.lastError
                ? tMailbox(mailboxErrorKey(mailbox.sync.lastError))
                : undefined
            }
          />
        )}
        <DocumentsTabs
          active={filters.tab}
          todoCount={exceptions.length}
          from={filters.from}
          to={filters.to}
        />
        <DocumentsFilters
          tab={filters.tab}
          direction={filters.direction}
          from={filters.from}
          to={filters.to}
        />
        {body}
      </div>
    </>
  );
}
