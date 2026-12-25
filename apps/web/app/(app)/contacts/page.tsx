import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Plus, Upload } from "lucide-react";
import { getSession } from "@/lib/session";
import { PageHeader } from "@/components/layout/page-header";
import { db } from "@/lib/db";
import { withVatNumbers } from "@/lib/contacts";
import { contacts } from "@opentab/db/schema";
import { eq, desc, count } from "drizzle-orm";
import { ContactList } from "./contact-list";
import { Pagination } from "@/components/ui/pagination";
import {
  parsePage,
  paginationOffset,
  DEFAULT_PAGE_SIZE,
} from "@/lib/pagination";

export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("contacts");
  const params = await searchParams;
  const page = parsePage(params);

  const [allContacts, [{ total }]] = await Promise.all([
    db
      .select()
      .from(contacts)
      .where(eq(contacts.orgId, session.org.id))
      .orderBy(desc(contacts.createdAt))
      .limit(DEFAULT_PAGE_SIZE)
      .offset(paginationOffset(page))
      .then((rows) => withVatNumbers(db, session.org.id, rows)),
    db
      .select({ total: count() })
      .from(contacts)
      .where(eq(contacts.orgId, session.org.id)),
  ]);

  return (
    <>
      <PageHeader
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
        actions={
          <div className="flex items-center gap-2">
            <Link
              href="/import/contacts"
              aria-label={t("import")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg border border-on-surface/20 text-on-surface font-medium text-sm hover:bg-surface-container-low transition-colors"
            >
              <Upload className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("import")}</span>
            </Link>
            <Link
              href="/contacts/new"
              aria-label={t("addContact")}
              className="inline-flex items-center gap-1.5 h-8 px-2 sm:px-3 rounded-lg bg-primary text-on-primary font-medium text-sm hover:bg-primary/80 transition-colors"
            >
              <Plus className="h-[18px] w-[18px]" />
              <span className="hidden sm:inline">{t("addContact")}</span>
            </Link>
          </div>
        }
      />
      <div className="px-6 py-6">
        <ContactList contacts={allContacts} />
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
