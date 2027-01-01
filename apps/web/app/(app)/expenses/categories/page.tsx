import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { getSession } from "@/lib/session";
import {
  listExpenseCategories,
  listExpenseGroups,
} from "@/lib/expenses/categories";
import { inOrg } from "@/lib/tenancy";
import { ensureCategoriesSeeded } from "@/lib/expenses/category-seed";
import { CategoryList } from "./category-list";

export default async function CategoriesPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("expenses");

  const { groups, categories } = await inOrg(
    { orgId: session.org.id, userId: session.user.id },
    async (db) => {
      await ensureCategoriesSeeded(session.org.id, session.org.countryCode, db);
      return {
        groups: await listExpenseGroups(db),
        categories: await listExpenseCategories(db, session.org.id),
      };
    },
  );

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Link
            href="/expenses"
            className="text-on-surface/50 hover:text-on-surface transition-colors"
          >
            <ArrowLeft className="h-6 w-6" />
          </Link>
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            {t("categoriesTitle")}
          </h1>
        </div>
      </div>
      <CategoryList groups={groups} categories={categories} />
    </div>
  );
}
