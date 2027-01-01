import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { runAction } from "@/lib/web-context";
import { can } from "@/lib/permissions";
import { todayInZone } from "@/lib/reports";
import { getSession } from "@/lib/session";
import { getUserFormatPrefs } from "../../accountant/user-format-prefs";
import { PeriodList } from "./period-list";

export default async function PeriodSettingsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session.role, "settings.manage")) redirect("/dashboard");

  const t = await getTranslations("settingsPeriods");
  const tNav = await getTranslations("settingsNav");
  const [periods, { dateFormat, timeZone }] = await Promise.all([
    runAction("search_fiscal_periods", {}),
    getUserFormatPrefs(session),
  ]);

  return (
    <>
      <PageHeader
        headingPrefix={tNav("sectionOrganisation")}
        heading={t("title")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="px-8 py-8 max-w-3xl mx-auto">
        <p className="text-sm text-on-surface-variant mb-6">
          {t("description")}
        </p>
        <PeriodList
          periods={unwrapResult(periods).items}
          dateFormat={dateFormat}
          timeZone={timeZone}
          today={todayInZone(new Date(), session.org.timeZone)}
        />
      </main>
    </>
  );
}
