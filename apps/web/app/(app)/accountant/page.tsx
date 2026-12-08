import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { SyncStatusNotice } from "@/components/sync-status-notice";
import { getMailboxAccountView } from "@/lib/mailbox";
import { getSession } from "@/lib/session";
import { mailboxErrorKey } from "../settings/integrations/mailbox/error-message";
import {
  defaultPeriod,
  getMonthChecklist,
  isFuturePeriod,
  isValidPeriod,
} from "@/lib/accountant-package";
import { ChecklistSection } from "./checklist-section";
import { PeriodPicker } from "./period-picker";

export default async function AccountantPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getSession())!;
  const t = await getTranslations("accountant");
  const tNav = await getTranslations("nav");
  const tMailbox = await getTranslations("settings.mailbox");

  const now = new Date();
  const requested = (await searchParams).period;
  const period =
    typeof requested === "string" &&
    isValidPeriod(requested) &&
    !isFuturePeriod(requested, now)
      ? requested
      : defaultPeriod(now);

  // Only an owner or admin can open the mailbox settings and fix it.
  const [checklist, mailbox] = await Promise.all([
    getMonthChecklist(session.org.id, period),
    session.role === "owner" || session.role === "admin"
      ? getMailboxAccountView(session.org.id)
      : null,
  ]);

  return (
    <>
      <PageHeader
        headingPrefix={tNav("accountant")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8">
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
        <PeriodPicker period={period} max={now.toISOString().slice(0, 7)} />
        <ChecklistSection checklist={checklist} />
      </main>
    </>
  );
}
