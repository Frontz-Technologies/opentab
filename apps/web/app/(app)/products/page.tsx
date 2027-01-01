import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus } from "lucide-react";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { inOrg } from "@/lib/tenancy";
import { products } from "@opentab/db/schema";
import { eq, desc, count } from "drizzle-orm";
import { ProductList } from "./product-list";
import { Pagination } from "@/components/ui/pagination";
import {
  parsePage,
  paginationOffset,
  DEFAULT_PAGE_SIZE,
} from "@/lib/pagination";

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("products");
  const params = await searchParams;
  const page = parsePage(params);

  const { allProducts, total } = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    async (db) => {
      const allProducts = await db
        .select()
        .from(products)
        .where(eq(products.orgId, session.org.id))
        .orderBy(desc(products.createdAt))
        .limit(DEFAULT_PAGE_SIZE)
        .offset(paginationOffset(page));
      const [{ total }] = await db
        .select({ total: count() })
        .from(products)
        .where(eq(products.orgId, session.org.id));
      return { allProducts, total };
    },
    { readOnly: true },
  );

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
        actions={
          <Link
            href="/products/new"
            aria-label={t("addProduct")}
            className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg bg-primary text-on-primary font-medium text-sm hover:bg-primary/80 transition-colors"
          >
            <Plus className="h-[18px] w-[18px]" />
            <span className="hidden sm:inline">{t("addProduct")}</span>
          </Link>
        }
      />
      <div className="px-6 py-6">
        <ProductList products={allProducts} />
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
