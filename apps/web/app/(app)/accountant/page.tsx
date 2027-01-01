import { inOrg } from "@/lib/tenancy";
import { can } from "@/lib/permissions";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { SyncStatusNotice } from "@/components/sync-status-notice";
import { getMailboxAccountView } from "@/lib/mailbox";
import { getScorecard } from "@/lib/inbox";
import { getSession } from "@/lib/session";
import { todayFor } from "@/lib/capabilities";
import { contextForWeb } from "@/lib/web-context";
import { mailboxErrorKey } from "../settings/integrations/mailbox/error-message";
import {
  defaultPeriod,
  getMonthChecklist,
  isFuturePeriod,
  isValidPeriod,
  listLiveShares,
  listPackages,
} from "@/lib/accountant-package";
import { AutoRefresh } from "./auto-refresh";
import { BuildButton } from "./build-button";
import { BuildsList } from "./builds-list";
import { ChecklistSection } from "./checklist-section";
import { PeriodPicker } from "./period-picker";
import { ScorecardSection } from "./scorecard-section";
import { getUserFormatPrefs } from "./user-format-prefs";

export default async function AccountantPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getSession())!;
  const t = await getTranslations("accountant");
  const tNav = await getTranslations("nav");
  const tMailbox = await getTranslations("settings.mailbox");

  // The user's own date (saved zone, else the country default), so the month
  // turns at their midnight, not UTC's.
  const ctx = await contextForWeb();
  const today = todayFor(ctx);
  const requested = (await searchParams).period;
  const period =
    typeof requested === "string" &&
    isValidPeriod(requested) &&
    !isFuturePeriod(requested, today)
      ? requested
      : defaultPeriod(today);

  const orgId = session.org.id;
  const scope = { orgId, userId: session.user.id };
  const [{ checklist, liveShares, scorecard, mailbox }, packages, format] =
    await Promise.all([
      inOrg(
        scope,
        async (db) => ({
          checklist: await getMonthChecklist(orgId, period, db),
          liveShares: await listLiveShares(orgId, period, db),
          scorecard: await getScorecard(orgId, today, db),
          // Only an owner or admin can open the mailbox settings and fix it.
          mailbox: can(session.role, "settings.manage")
            ? await getMailboxAccountView(orgId, db)
            : null,
        }),
        { readOnly: true },
      ),
      // Its own scope: the list fails stale builds, so it writes.
      inOrg(scope, (db) => listPackages(orgId, period, db)),
      getUserFormatPrefs(session),
    ]);
  const building = packages.some((p) => p.status === "building");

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
        <p className="text-sm text-on-surface-variant">{t("subtitle")}</p>
        <div className="flex flex-wrap items-end gap-4">
          <PeriodPicker period={period} max={today.slice(0, 7)} />
          <BuildButton period={period} building={building} />
        </div>
        <ChecklistSection checklist={checklist} />
        <ScorecardSection scorecard={scorecard} />
        <BuildsList
          packages={packages}
          liveShares={liveShares}
          format={format}
          canShare={can(session.role, "settings.manage")}
        />
        <AutoRefresh active={building} />
      </main>
    </>
  );
}
