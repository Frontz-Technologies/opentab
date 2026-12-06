import { BarChart3, Clock, CreditCard, TrendingUp } from "lucide-react";
import { getSession } from "@/lib/session";
import { formatMoney } from "@/lib/currency";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/layout/page-header";
import { QuickSetup } from "@/components/onboarding/quick-setup";
import { KpiCard } from "@/components/reports/kpi-card";
import { DashboardClient } from "./dashboard-client";
import { getDashboardData, hasAnyData } from "./actions";
import type { PeriodKey } from "@/lib/reports/types";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = (await getSession())!;
  const t = await getTranslations("dashboard");

  const params = await searchParams;
  const period = (params.period as PeriodKey) || "month";
  const dataExists = await hasAnyData();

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
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    label: t("revenue"),
                    icon: TrendingUp,
                    variant: "hero" as const,
                  },
                  { label: t("outstanding"), icon: Clock },
                  { label: t("expenses"), icon: CreditCard },
                ].map((kpi) => (
                  <KpiCard
                    key={kpi.label}
                    label={kpi.label}
                    value={formatMoney(0, session.org.defaultCurrency)}
                    icon={kpi.icon}
                    changePercent={null}
                    secondary=""
                    variant={kpi.variant}
                  />
                ))}
              </div>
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
  const result = await getDashboardData(period);
  const { insights, ...data } = result;
  return (
    <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
      <div className="lg:col-span-3">
        <DashboardClient
          initialData={data}
          initialInsights={insights}
          currency={session.org.defaultCurrency}
        />
      </div>
      <div>
        <QuickSetup
          completedSteps={(session.org.setupCompletedSteps as string[]) || []}
        />
      </div>
    </div>
  );
}
