import { getSession } from "@/lib/session";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getCountryProvider } from "@/lib/country";
import { vatPeriodRange } from "@/lib/reports";
import { ReportsTabs } from "../reports-tabs";
import { getToolContext } from "@/lib/tool-catalogue";
import { todayInZone } from "@/lib/reports";
import { VatClient } from "./vat-client";

export default async function VatReportPage() {
  const session = (await getSession())!;
  const provider = getCountryProvider(session.org.countryCode);

  if (!provider.capabilities.vatReport) {
    redirect("/reports");
  }

  const t = await getTranslations("reports");
  const tNav = await getTranslations("nav");

  // The period the business files for, on the user's own calendar date.
  const ctx = await getToolContext(session);
  const {
    start: startDate,
    end: endDate,
    period,
  } = vatPeriodRange(
    session.org.vatPeriod,
    todayInZone(ctx.now(), ctx.org.timeZone),
  );

  return (
    <>
      <PageHeader
        headingPrefix={tNav("reports")}
        heading={t("vat")}
        userName={session.user.name}
        userEmail={session.user.email}
      />
      <main className="w-full px-8 py-8 max-w-7xl mx-auto">
        <ReportsTabs active="vat" provider={provider} />
        <VatClient
          defaultStart={startDate}
          defaultEnd={endDate}
          defaultPreset={period === "monthly" ? "month" : "quarter"}
          currency={session.org.defaultCurrency}
        />
      </main>
    </>
  );
}
