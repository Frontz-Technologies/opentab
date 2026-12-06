import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Pagination } from "@/components/ui/pagination";
import {
  countDocuments,
  describeExceptions,
  listDocuments,
  listExceptions,
} from "@/lib/documents";
import { documentFilterSchema } from "@/lib/entities";
import { DEFAULT_PAGE_SIZE, paginationOffset } from "@/lib/pagination";
import { getSession } from "@/lib/session";
import { DocumentList } from "./document-list";
import { DocumentsFilters } from "./documents-filters";
import { DocumentsTabs } from "./documents-tabs";
import { TodoList } from "./todo-list";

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
  const params = await searchParams;
  const filters = documentFilterSchema.parse({
    tab: first(params.tab),
    direction: first(params.direction),
    from: first(params.from),
    to: first(params.to),
    page: first(params.page),
  });
  const orgId = session.org.id;
  const period = { from: filters.from, to: filters.to };

  const exceptions = await listExceptions(orgId, { period });
  let body;
  if (filters.tab === "todo") {
    body = <TodoList rows={await describeExceptions(orgId, exceptions)} />;
  } else {
    const query = { direction: filters.direction, period };
    const [rows, total] = await Promise.all([
      listDocuments(orgId, {
        ...query,
        limit: DEFAULT_PAGE_SIZE,
        offset: paginationOffset(filters.page),
      }),
      countDocuments(orgId, query),
    ]);
    body = (
      <>
        <DocumentList rows={rows} />
        <Pagination
          totalItems={total}
          pageSize={DEFAULT_PAGE_SIZE}
          currentPage={filters.page}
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
