import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { getSession } from "@/lib/session";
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

export default async function AccountantPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getSession())!;
  const t = await getTranslations("accountant");
  const tNav = await getTranslations("nav");

  const now = new Date();
  const requested = (await searchParams).period;
  const period =
    typeof requested === "string" &&
    isValidPeriod(requested) &&
    !isFuturePeriod(requested, now)
      ? requested
      : defaultPeriod(now);

  const [checklist, packages, liveShares] = await Promise.all([
    getMonthChecklist(session.org.id, period),
    listPackages(session.org.id, period),
    listLiveShares(session.org.id, period),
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
        <p className="text-sm text-on-surface-variant">{t("subtitle")}</p>
        <div className="flex flex-wrap items-end gap-4">
          <PeriodPicker period={period} max={now.toISOString().slice(0, 7)} />
          <BuildButton period={period} building={building} />
        </div>
        <ChecklistSection checklist={checklist} />
        <BuildsList
          packages={packages}
          liveShares={liveShares}
          canShare={session.role === "owner" || session.role === "admin"}
        />
        <AutoRefresh active={building} />
      </main>
    </>
  );
}
