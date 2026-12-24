import { BarChart3 } from "lucide-react";
import { getSession } from "@/lib/session";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { QuickSetup } from "@/components/onboarding/quick-setup";
import { PinnedWidgets } from "@/components/dashboard/pinned-widgets";
import { loadPinnedWidgets } from "@/lib/dashboard-widgets";
import { isFeatureEnabled } from "@/lib/ai";
import { DashboardClient } from "./dashboard-client";
import { EmptyKpiCards } from "./empty-kpi-cards";
import { unwrapResult } from "@/components/forms/unwrap-result";
import { getDashboardData, hasAnyData } from "./actions";
import type { PeriodKey } from "@/lib/reports/types";
import { getCountryProvider } from "@/lib/country";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getSession())!;
  const t = await getTranslations("dashboard");

  const params = await searchParams;
  const period = (params.period as PeriodKey) || "month";
  const dataExists = unwrapResult(await hasAnyData()).hasData;

  const hour = new Date().getHours();
  const greetingKey =
    hour < 12
      ? "greetingMorning"
      : hour < 18
        ? "greetingAfternoon"
        : "greetingEvening";
  const firstName = session.user.name.split(" ")[0] || session.user.name;

  return (
    <>
      <PageHeader userName={session.user.name} userEmail={session.user.email} />
      <main className="px-6 py-8 max-w-7xl mx-auto">
        <h1 className="font-headline text-3xl sm:text-4xl font-bold text-on-surface tracking-tight mb-8">
          {t(greetingKey, { name: firstName })}
        </h1>
        {dataExists ? (
          <DashboardWithData period={period} session={session} />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-6">
              <EmptyKpiCards
                currency={session.org.defaultCurrency}
                labels={{
                  revenue: t("revenue"),
                  outstanding: t("outstanding"),
                  expenses: t("expenses"),
                }}
              />
              <div className="bg-surface-container-low rounded-2xl p-8 min-h-[300px] flex flex-col items-center justify-center">
                <BarChart3 className="h-9 w-9 text-on-surface/20 mb-4" />
                <p className="text-on-surface-variant text-sm">{t("noData")}</p>
              </div>
            </div>
            <div>
              <QuickSetup
                completedSteps={
                  (session.org.setupCompletedSteps as string[]) || []
                }
                integrationKinds={declaredKinds(session.org.countryCode)}
              />
            </div>
          </div>
        )}
      </main>
    </>
  );
}

async function DashboardWithData({
  period,
  session,
}: {
  period: PeriodKey;
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>;
}) {
  // Widgets never reject: a failing tool shows as an error card.
  const [result, widgets] = await Promise.all([
    getDashboardData(period),
    loadPinnedWidgets(session),
  ]);
  const { insights, ...data } = unwrapResult(result);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
      <div className="lg:col-span-3">
        <PinnedWidgets
          widgets={widgets}
          chatEnabled={isFeatureEnabled("chat")}
        />
        <DashboardClient
          initialData={data}
          initialInsights={insights}
          currency={session.org.defaultCurrency}
        />
      </div>
      <div>
        <QuickSetup
          completedSteps={(session.org.setupCompletedSteps as string[]) || []}
          integrationKinds={declaredKinds(session.org.countryCode)}
        />
      </div>
    </div>
  );
}

function declaredKinds(countryCode: string | null): string[] {
  return getCountryProvider(countryCode).integrations.map((i) => i.kind);
}
