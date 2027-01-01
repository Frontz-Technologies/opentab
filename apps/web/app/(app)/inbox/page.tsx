import { inOrg } from "@/lib/tenancy";
import { can } from "@/lib/permissions";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { X } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { SyncStatusNotice } from "@/components/sync-status-notice";
import { Pagination } from "@/components/ui/pagination";
import { countExpenseIssues, describeExceptions, listInbox } from "@/lib/inbox";
import { fillMissingVat } from "@/lib/country";
import { inboxFilterSchema } from "@/lib/entities";
import {
  clampPage,
  DEFAULT_PAGE_SIZE,
  paginationOffset,
} from "@/lib/pagination";
import { getMailboxAccountView } from "@/lib/mailbox";
import { getSession } from "@/lib/session";
import { mailboxErrorKey } from "../settings/integrations/mailbox/error-message";
import { getUserNumberFormat } from "../documents/user-number-format";
import { supplierOptions } from "../documents/supplier-options";
import { InboxList } from "./inbox-list";

type SearchParams = Record<string, string | string[] | undefined>;

const first = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value;

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const t = await getTranslations("inbox");
  const tMailbox = await getTranslations("settings.mailbox");
  const params = await searchParams;
  const filters = inboxFilterSchema.parse({
    from: first(params.from),
    to: first(params.to),
    page: first(params.page),
  });
  const orgId = session.org.id;
  // Only an owner or admin can open the mailbox settings and fix it.
  const numberFormat = await getUserNumberFormat(session.user.id);

  const { mailbox, expenseCounts, total, page, rows, suppliers } = await inOrg(
    { orgId, userId: session.user.id },
    async (db) => {
      const mailbox = can(session.role, "settings.manage")
        ? await getMailboxAccountView(orgId, db)
        : null;
      const [items, expenseCounts] = await Promise.all([
        listInbox(
          orgId,
          { period: { from: filters.from, to: filters.to } },
          db,
        ),
        countExpenseIssues(orgId, db),
      ]);
      // The number in the heading is the length of the whole list, not of a page.
      const total = items.length;
      // A page number past the end shows the last page, not an empty list.
      const page = clampPage(filters.page, total);
      const offset = paginationOffset(page);
      const rows = await describeExceptions(
        orgId,
        items.slice(offset, offset + DEFAULT_PAGE_SIZE),
        db,
        fillMissingVat,
      );
      const suppliers = await supplierOptions(db, orgId, rows);
      return { mailbox, expenseCounts, total, page, rows, suppliers };
    },
    { readOnly: true },
  );
  const needAttention = expenseCounts.any;
  const range = [filters.from, filters.to].filter(Boolean).join(" - ");

  return (
    <>
      <PageHeader
        heading={total > 0 ? t("heading", { count: total }) : t("title")}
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
        {needAttention > 0 ? (
          <p className="mb-4 text-sm">
            <Link
              href="/expenses?needs=any"
              className="underline-offset-4 hover:underline"
            >
              {t("expensesNeedAttention", { count: needAttention })}
            </Link>
          </p>
        ) : null}
        {range ? (
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Link
              href="/inbox"
              aria-label={t("clearPeriod")}
              className="inline-flex items-center gap-1 rounded-full bg-surface-container-highest px-3 py-1 text-sm text-on-surface-variant"
            >
              {range}
              <X className="size-3.5" aria-hidden />
            </Link>
            <span className="text-sm text-on-surface/60">
              {t("periodHint")}
            </span>
          </div>
        ) : null}
        <InboxList
          rows={rows}
          canEdit={can(session.role, "books.write")}
          numberFormat={numberFormat}
          suppliers={suppliers}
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
